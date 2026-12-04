import importlib

import pytest
from modules.shared import config


PRODUCTION_URL = 'mongodb+srv://termjob.bnwy4et.mongodb.net'


@pytest.fixture(autouse=True)
def clean_deployment_environment(monkeypatch):
    for key in (
        'VERCEL', 'VERCEL_ENV', 'VERCEL_GIT_COMMIT_REF', 'TERMJOBS_ENVIRONMENT',
        'MONGODB_URL', 'MONGODB_URL_MAIN', 'MONGODB_URL_PROD',
        'MONGODB_URL_DEV_QA', 'MONGODB_URL_DEV', 'MONGODB_URL_QA',
    ):
        monkeypatch.delenv(key, raising=False)


def set_vercel_environment(monkeypatch, environment, branch):
    monkeypatch.setenv('VERCEL', '1')
    monkeypatch.setenv('VERCEL_ENV', environment)
    monkeypatch.setenv('VERCEL_GIT_COMMIT_REF', branch)


@pytest.mark.parametrize('branch', ['dev', 'qa', 'bashaar_edit', 'Bashaar_edit', 'feature/new', 'staging', 'master', 'production', '', 'detached-sha'])
def test_every_non_main_branch_ignores_production_overrides(monkeypatch, branch):
    set_vercel_environment(monkeypatch, 'preview', branch)
    monkeypatch.setenv('TERMJOBS_ENVIRONMENT', 'production')
    monkeypatch.setenv('MONGODB_URL', 'mongodb://production')
    monkeypatch.setenv('MONGODB_URL_MAIN', 'mongodb://production')
    monkeypatch.setenv('MONGODB_URL_DEV_QA', 'mongodb://testing')
    token = config.current_cluster_var.set('main')
    try:
        assert config.get_active_cluster() == 'dev_qa'
        assert config.resolve_mongodb_url() == 'mongodb://testing'
        assert config.get_mongodb_url_for_cluster('main') == 'mongodb://testing'
    finally:
        config.current_cluster_var.reset(token)


def test_main_uses_production_and_can_handle_preview_calendar_callback(monkeypatch):
    set_vercel_environment(monkeypatch, 'production', 'main')
    monkeypatch.setenv('TERMJOBS_ENVIRONMENT', 'qa')
    monkeypatch.setenv('MONGODB_URL', PRODUCTION_URL)
    token = config.current_cluster_var.set(None)
    try:
        assert config.get_active_cluster() == 'main'
        assert config.resolve_mongodb_url() == PRODUCTION_URL
        config.current_cluster_var.set('dev_qa')
        assert config.get_active_cluster() == 'dev_qa'
    finally:
        config.current_cluster_var.reset(token)


def test_explicit_client_cannot_reuse_production_pool_on_feature_branch(monkeypatch):
    shared = importlib.import_module('modules.shared.db')
    set_vercel_environment(monkeypatch, 'preview', 'feature/test')
    production, testing = object(), object()
    monkeypatch.setattr(shared, '_clients', {'main': production, 'dev_qa': testing})
    assert shared._get_client('main') is testing


def test_screening_uses_shared_database(monkeypatch):
    from modules.candidate_screening_agent.services import db_service
    shared = importlib.import_module('modules.shared.db')
    monkeypatch.setenv('MONGODB_URL', 'mongodb://production')
    assert db_service.get_db() is shared.db


@pytest.mark.parametrize('branch,expected', [('feature/test', 'dev_qa'), ('main', 'main')])
def test_request_headers_cannot_override_branch(monkeypatch, branch, expected):
    import asyncio
    from starlette.requests import Request
    from starlette.responses import Response
    import main
    set_vercel_environment(monkeypatch, 'production' if expected == 'main' else 'preview', branch)
    request = Request({'type': 'http', 'method': 'GET', 'path': '/', 'query_string': b'',
                       'headers': [(b'host', b'termjobs.in'), (b'origin', b'https://term-jobs-git-qa-test.vercel.app')]})
    async def next_handler(request):
        assert config.get_active_cluster() == expected
        return Response('ok')
    response = asyncio.run(main.vercel_routing_middleware(request, next_handler))
    assert response.status_code == (403 if expected == 'main' else 200)


def test_main_branch_preview_deployment_cannot_select_production(monkeypatch):
    set_vercel_environment(monkeypatch, 'preview', 'main')
    monkeypatch.setenv('TERMJOBS_ENVIRONMENT', 'production')
    monkeypatch.setenv('MONGODB_URL_DEV_QA', 'mongodb://testing')
    assert config.get_active_cluster() == 'dev_qa'
    assert config.get_mongodb_url_for_cluster('main') == 'mongodb://testing'


def test_qa_rejects_production_host_even_with_different_credentials(monkeypatch):
    set_vercel_environment(monkeypatch, 'preview', 'qa')
    monkeypatch.setenv('MONGODB_URL_MAIN', 'mongodb://prod-user:secret@production/database')
    monkeypatch.setenv('MONGODB_URL_DEV_QA', 'mongodb://test-user:other@production/other-database')
    with pytest.raises(RuntimeError, match='Connection refused'):
        config.get_mongodb_url_for_cluster('dev_qa')


def test_qa_generic_testing_url_is_not_misidentified_as_production(monkeypatch):
    set_vercel_environment(monkeypatch, 'preview', 'qa')
    monkeypatch.setenv('MONGODB_URL', 'mongodb://testing')
    assert config.get_mongodb_url_for_cluster('dev_qa') == 'mongodb://testing'


@pytest.mark.parametrize('headers', [
    {'origin': 'http://localhost:5173'},
    {'origin': 'https://term-jobs-git-qa-team.vercel.app'},
    {'referer': 'https://termjobs-git-dev-team.vercel.app/dashboard/superadmin'},
    {'referer': 'https://qa.termjobs.in/dashboard'},
    {'x-termjobs-required-cluster': 'dev_qa'},
])
def test_production_refuses_preview_frontends_and_required_cluster_mismatch(headers):
    from modules.shared.database_access import rejects_environment_request
    assert rejects_environment_request(headers, 'main') is True
    assert rejects_environment_request(headers, 'dev_qa') is False


def test_production_and_qa_requests_do_not_select_each_others_database():
    from modules.shared.database_access import rejects_environment_request
    assert rejects_environment_request({'origin': 'https://termjobs.in'}, 'main') is False
    assert rejects_environment_request({'x-termjobs-required-cluster': 'main'}, 'dev_qa') is True


def test_production_has_no_embedded_credential_fallback(monkeypatch):
    set_vercel_environment(monkeypatch, 'production', 'main')
    with pytest.raises(RuntimeError, match='not configured'):
        config.get_mongodb_url_for_cluster('main')


def test_environment_probe_does_not_access_any_database(monkeypatch):
    import json
    import main
    monkeypatch.setattr(config, 'get_active_cluster', lambda: 'dev_qa')
    class ForbiddenDatabase:
        def __getattr__(self, name):
            pytest.fail('Environment probe accessed a database')
        def __getitem__(self, name):
            pytest.fail('Environment probe accessed a database')
    monkeypatch.setattr(importlib.import_module('modules.shared.db'), 'db', ForbiddenDatabase())
    assert json.loads(main.api_environment().body) == {'active_cluster': 'dev_qa'}


def test_local_main_checkout_uses_demo(monkeypatch):
    monkeypatch.setenv('GIT_BRANCH', 'main')
    monkeypatch.setenv('TERMJOBS_ENVIRONMENT', 'production')
    monkeypatch.setenv('MONGODB_URL_MAIN', PRODUCTION_URL)
    monkeypatch.setenv('MONGODB_URL', 'mongodb://testing')
    assert config.resolve_mongodb_url() == 'mongodb://testing'


@pytest.mark.parametrize('branch', ['dev', 'qa', 'Bashaar_edit'])
def test_non_main_vercel_production_target_uses_demo(monkeypatch, branch):
    set_vercel_environment(monkeypatch, 'production', branch)
    monkeypatch.setenv('MONGODB_URL_MAIN', PRODUCTION_URL)
    monkeypatch.setenv('MONGODB_URL', 'mongodb://testing')
    assert config.resolve_mongodb_url() == 'mongodb://testing'


def test_vercel_production_requires_branch_metadata(monkeypatch):
    set_vercel_environment(monkeypatch, 'production', '')
    monkeypatch.setenv('MONGODB_URL', PRODUCTION_URL)
    with pytest.raises(RuntimeError, match='requires Git branch metadata'):
        config.resolve_mongodb_url()


def test_preview_rejects_production_host_in_generic_url(monkeypatch):
    set_vercel_environment(monkeypatch, 'preview', 'qa')
    monkeypatch.setenv('MONGODB_URL', 'mongodb://testing,termjob.bnwy4et.mongodb.net./')
    with pytest.raises(RuntimeError, match='Connection refused'):
        config.resolve_mongodb_url()


def test_production_rejects_demo_url(monkeypatch):
    set_vercel_environment(monkeypatch, 'production', 'main')
    monkeypatch.setenv('MONGODB_URL', 'mongodb://testing')
    with pytest.raises(RuntimeError, match='Connection refused'):
        config.resolve_mongodb_url()


def test_demo_requires_configured_url():
    with pytest.raises(RuntimeError, match='Demo database URL is not configured'):
        config.resolve_mongodb_url()
