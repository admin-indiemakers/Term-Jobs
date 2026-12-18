"""Shared extraction entry point for candidate uploads."""

from pathlib import Path

from modules.candidate.document_scan import scan_document


def extract_text(file_path: str, file_type: str) -> str:
    return scan_document(Path(file_path).read_bytes(), f"resume.{file_type}")["text"]
