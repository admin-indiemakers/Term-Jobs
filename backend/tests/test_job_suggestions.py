import mongomock
from modules.requisition.suggestions import suggestions


def test_rank_and_exclude():
    db = mongomock.MongoClient().db
    job = dict(title='Frontend Developer', skills='React, TypeScript', job_description='Build dashboards')
    db.candidates.insert_many([
        dict(id='profile', skills=['React', 'TypeScript']),
        dict(id='partial', extracted_text='React developer'),
        dict(id='wrong', extracted_text='Reactive programming'),
        dict(id='duplicate', candidate_email='A@example.org', skills=['React']),
        dict(id='removed', is_deleted=True, extracted_text='React TypeScript'),
    ])
    db.candidate_submissions.insert_one(dict(id='best', candidate_email='a@example.org',
                                             resume_text='Front-end dashboards React.js TypeScript'))
    result = suggestions(db, job)
    assert [c['id'] for c in result] == ['best']
    assert result[0]['hits'] == 2
    assert result[0]['resume']
    assert 'resume_text' not in result[0]
    job['candidates'] = [{'id': 'duplicate'}]
    assert [c['id'] for c in suggestions(db, job)] == []


def test_title_only():
    db = mongomock.MongoClient().db
    db.candidates.insert_one(dict(id='1', extracted_text='Python developer'))
    assert suggestions(db, dict(title='Python Engineer'))[0]['id'] == '1'
    assert not suggestions(db, dict(title='Java Engineer'))


def test_relevance_and_no_arbitrary_limit():
    db = mongomock.MongoClient().db
    db.candidates.insert_many([
        dict(id='weak', extracted_text='React Developer with SQL'),
        dict(id='unrelated', extracted_text='Data Analyst SQL Docker TypeScript'),
        dict(id='negative', extracted_text='No experience with React Developer TypeScript Docker SQL'),
        dict(id='full', extracted_text='React Developer TypeScript Docker SQL React'),
        *[dict(id=str(i), extracted_text='React Engineer TypeScript SQL') for i in range(12)],
    ])
    rows = suggestions(db, dict(title='React Developer', skills='React, TypeScript, SQL, Docker'))
    assert len(rows) == 13
    assert rows[0]['id'] == 'full'
    assert rows[-1]['missing'] == ['docker']
    assert not suggestions(db, dict(title='Developer'))


def test_title_terms_must_be_close():
    db = mongomock.MongoClient().db
    db.candidates.insert_many([
        dict(id='1', extracted_text='Sales team\nLogistics Manager'),
        dict(id='2', extracted_text='Sales Manager'),
    ])
    assert [r['id'] for r in suggestions(db, dict(title='Sales Manager'))] == ['2']
