"""Local, page-aware extraction for candidate documents."""
import re
import shutil
import subprocess
from io import BytesIO
from pathlib import Path
from threading import Lock
from contextlib import closing
from zipfile import ZipFile

VERSION = 1
TESSDATA = Path(__file__).with_name('tessdata')
PDF_RENDER_LOCK = Lock()


def document_type(data, filename):
    if data.startswith(b'%PDF-'):
        return 'pdf'
    if data.startswith(b'PK'):
        return 'docx'
    if data.startswith(bytes.fromhex('d0cf11e0a1b11ae1')) or data.lstrip().startswith(b'{\\rtf'):
        return 'doc'
    return Path(filename).suffix.lower().lstrip('.')


def ocr(image):
    try:
        from tesserocr import PyTessBaseAPI
    except ImportError:
        binary = shutil.which('tesseract')
        if not binary:
            raise RuntimeError('OCR engine unavailable')
        buffer = BytesIO()
        image.save(buffer, format='PNG')
        return subprocess.run(
            [binary, 'stdin', 'stdout', '--tessdata-dir', str(TESSDATA), '-l', 'eng', '--psm', '3'],
            input=buffer.getvalue(), capture_output=True, check=True, timeout=20,
        ).stdout.decode('utf-8')
    with PyTessBaseAPI(path=str(TESSDATA), lang='eng', psm=3) as engine:
        engine.SetImage(image)
        return engine.GetUTF8Text()


def merge_text(*values):
    seen = set()
    lines = []
    for value in values:
        for line in value.splitlines():
            key = ' '.join(line.casefold().split())
            if key and key not in seen:
                seen.add(key)
                lines.append(line.strip())
    return '\n'.join(lines)


def pdf_pages(data, *, use_ocr):
    from pypdf import PdfReader
    reader = PdfReader(BytesIO(data))
    if len(reader.pages) > 250:
        raise ValueError('Document exceeds the 250-page scanning limit')
    for index, page in enumerate(reader.pages):
        text, layout, image_count = '', '', 0
        try:
            text = page.extract_text() or ''
            layout = page.extract_text(extraction_mode='layout') or ''
            image_count = len(page.images)
        except Exception:
            pass
        # Scan sparse pages as well as pages containing images alongside native text.
        needs_ocr = image_count > 0 or len(re.findall(r'\w', text)) < 40 or '\ufffd' in text
        scanned, problem = '', ''
        if needs_ocr and use_ocr:
            try:
                import pypdfium2 as pdfium
                with PDF_RENDER_LOCK, pdfium.PdfDocument(data) as document:
                    with closing(document[index]) as rendered_page:
                        width, height = rendered_page.get_size()
                        scale = min(3, 3000 / max(width, height))
                        with closing(rendered_page.render(scale=scale)) as bitmap:
                            image = bitmap.to_pil().convert('RGB')
                scanned = ocr(image)
            except Exception:
                problem = 'OCR could not read this page'
        elif needs_ocr:
            problem = 'OCR pending'
        yield dict(page=index + 1, text=merge_text(text, layout, scanned),
                   method='native + OCR' if scanned else 'native', warning=problem)


def word_xml(data, *, use_ocr):
    from lxml import etree
    from PIL import Image
    namespace = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
    with ZipFile(BytesIO(data)) as archive:
        members = archive.infolist()
        if sum(item.file_size for item in members) > 25_000_000:
            raise ValueError('Expanded Word document is too large')
        text = []
        warning = ''
        for entry in members:
            if re.fullmatch(r'word/(document|header\d+|footer\d+|footnotes|endnotes)\.xml', entry.filename):
                xml = etree.fromstring(archive.read(entry), parser=etree.XMLParser(resolve_entities=False, no_network=True))
                for paragraph in xml.iter(namespace + 'p'):
                    # Nested paragraphs in text boxes are visited independently.
                    parts = [node.text or '' for node in paragraph.iter(namespace + 't')
                             if next(node.iterancestors(namespace + 'p'), None) == paragraph]
                    text.append(''.join(parts))
            elif entry.filename.startswith('word/media/') and not entry.is_dir():
                if not use_ocr:
                    warning = 'OCR pending'
                    continue
                try:
                    with Image.open(BytesIO(archive.read(entry))) as image:
                        if image.width * image.height > 30_000_000:
                            raise ValueError('Embedded image too large')
                        image.thumbnail((3000, 3000))
                        text.append(ocr(image.convert('RGB')))
                except Exception:
                    warning = 'Some embedded images could not be read'
        return dict(page=None, text=merge_text('\n'.join(text)), method='Word text and images', warning=warning)


def word_binary(data):
    # Word 97–2003 stores text in a piece table, which preserves mixed encodings.
    import olefile
    import struct
    if data.lstrip().startswith(b'{\\rtf'):
        from striprtf.striprtf import rtf_to_text
        return rtf_to_text(data.decode('latin-1'))
    with olefile.OleFileIO(BytesIO(data)) as document:
        def read_stream(name):
            if document.get_size(name) > 25_000_000:
                raise ValueError('Word stream too large')
            return document.openstream(name).read()

        word = read_stream('WordDocument')
        flags = struct.unpack_from('<H', word, 10)[0]
        if flags & 0x8100:
            raise ValueError('Encrypted Word document')
        table = read_stream('1Table' if flags & 0x0200 else '0Table')
        offset = 32
        for size in (2, 4):
            count = struct.unpack_from('<H', word, offset)[0]
            offset += 2 + count * size
        count = struct.unpack_from('<H', word, offset)[0]
        if count < 34:
            raise ValueError('Unsupported legacy Word version')
        start, size = struct.unpack_from('<II', word, offset + 2 + 33 * 8)
        clx = table[start:start + size]
        cursor = 0
        while clx[cursor] == 1:
            cursor += 3 + struct.unpack_from('<H', clx, cursor + 1)[0]
        if clx[cursor] != 2:
            raise ValueError('Invalid Word piece table')
        length = struct.unpack_from('<I', clx, cursor + 1)[0]
        pieces = clx[cursor + 5:cursor + 5 + length]
        if len(pieces) != length or length < 4 or (length - 4) % 12:
            raise ValueError('Invalid Word piece table length')
        count = (length - 4) // 12
        chars = struct.unpack_from(f'<{count + 1}I', pieces)
        text = []
        for index in range(count):
            position = struct.unpack_from('<I', pieces, (count + 1) * 4 + index * 8 + 2)[0]
            single_byte = bool(position & 0x40000000)
            position &= 0x3fffffff
            extent = chars[index + 1] - chars[index]
            if single_byte:
                position //= 2
            else:
                extent *= 2
            if not 0 <= extent <= len(word) - position:
                raise ValueError('Invalid Word text range')
            text.append(word[position:position + extent].decode('cp1252' if single_byte else 'utf-16le', errors='replace'))
    return re.sub(r'[\x00-\x08\x0e-\x1f]', '', re.sub(r'[\r\x0b\x0c\x07]', '\n', ''.join(text)))


def scan_document(data, filename, *, use_ocr=True):
    kind = document_type(data, filename)
    if len(data) > 12_000_000:
        raise ValueError('Document exceeds the scanning size limit')
    if kind == 'pdf':
        pages = list(pdf_pages(data, use_ocr=use_ocr))
    elif kind == 'docx':
        pages = [word_xml(data, use_ocr=use_ocr)]
    elif kind == 'doc':
        pages = [dict(page=None, text=word_binary(data), method='Word text', warning='')]
    else:
        raise ValueError('Unsupported document format')
    for page in pages:
        if not page['text'].strip() and not page['warning']:
            page['warning'] = 'No readable text'
    text = '\n\n'.join(page['text'] for page in pages)
    status = 'failed' if not text.strip() else 'partial' if any(p['warning'] for p in pages) else 'complete'
    return dict(version=VERSION, status=status, pages=pages, text=text)
