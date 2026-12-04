from contextvars import ContextVar
from typing import Any
import os
from pathlib import Path
from urllib.parse import urlsplit
from dotenv import dotenv_values
from pydantic_settings import BaseSettings, SettingsConfigDict

current_cluster_var: ContextVar[str | None] = ContextVar("current_cluster", default=None)

backend_env = Path(__file__).resolve().parent.parent.parent / ".env"
if not os.getenv("VERCEL"):
    for key, value in dotenv_values(backend_env).items():
        if value is not None and not key.startswith("VERCEL"):
            os.environ.setdefault(key, value)

# Keep this guard independent of which credentials the deployment received.
PRODUCTION_MONGODB_HOSTS = {"termjob.bnwy4et.mongodb.net"}


def is_dev_qa_environment() -> bool:
    """Only Vercel Production from main can connect to the main database."""
    if not os.getenv("VERCEL") or os.getenv("VERCEL_ENV") != "production":
        return True
    branch = os.getenv("VERCEL_GIT_COMMIT_REF")
    if not branch:
        raise RuntimeError("Vercel Production requires Git branch metadata.")
    return branch != "main"


def _mongodb_hosts(url: str) -> set[str]:
    authority = urlsplit(url).netloc.rsplit("@", 1)[-1]
    hosts = (urlsplit(f"//{server}").hostname for server in authority.split(","))
    return {host.rstrip(".") for host in hosts if host}


def get_mongodb_url_for_cluster(cluster: str) -> str:
    """Read the deployment's MongoDB URL, with support for existing env names."""
    is_demo = is_dev_qa_environment()
    production_url = os.getenv("MONGODB_URL_MAIN") or os.getenv("MONGODB_URL_PROD")
    generic_url = os.getenv("MONGODB_URL")
    if is_demo or cluster == "dev_qa":
        # Production can service a demo calendar callback only with a dedicated demo URI.
        demo_url = (
            os.getenv("MONGODB_URL_DEV_QA")
            or os.getenv("MONGODB_URL_DEV")
            or os.getenv("MONGODB_URL_QA")
            or (generic_url if is_demo else None)
        )
        if not demo_url:
            raise RuntimeError("Demo database URL is not configured.")
        production_hosts = PRODUCTION_MONGODB_HOSTS | _mongodb_hosts(production_url or "")
        if not is_demo:
            production_hosts |= _mongodb_hosts(generic_url or "")
        if _mongodb_hosts(demo_url) & production_hosts:
            raise RuntimeError("QA/dev database configuration points to a production database host. Connection refused.")
        return demo_url

    url = production_url or generic_url
    if not url:
        raise RuntimeError("Production database URL is not configured.")
    hosts = _mongodb_hosts(url)
    if not hosts or not hosts <= PRODUCTION_MONGODB_HOSTS:
        raise RuntimeError("Production database URL points outside the main database. Connection refused.")
    return url


def get_active_cluster() -> str:
    """Resolve the deployment cluster or the demo calendar callback context."""
    if is_dev_qa_environment():
        return "dev_qa"
    ctx_cluster = current_cluster_var.get()
    if ctx_cluster in ("dev_qa", "main"):
        return ctx_cluster
    return "main"


def resolve_mongodb_url() -> str:
    """Resolve database URL ensuring dev and qa branches/requests never connect to main production database."""
    return get_mongodb_url_for_cluster(get_active_cluster())


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=str(backend_env), env_file_encoding="utf-8", extra="ignore")

    # MongoDB
    mongo_db_name: str = os.getenv("MONGO_DB_NAME", "termjobs")

    @property
    def mongodb_url(self) -> str:
        return resolve_mongodb_url()

    # Groq (cloud LLM)
    groq_api_key: str = os.getenv("GROQ_API_KEY", "")
    groq_base_url: str = "https://api.groq.com/openai/v1"
    groq_default_model: str = os.getenv("GROQ_MODEL", "openai/gpt-oss-20b")
    model_tiers: dict[str, str] = {
        "small": "openai/gpt-oss-20b",
        "mid": "openai/gpt-oss-20b",
        "large": "openai/gpt-oss-20b",
    }

    # Agent guardrails
    max_intake_turns: int = 8
    max_tool_calls: int = 5
    max_refinements: int = 5
    confidence_threshold: float = 0.7

    # Calendar OAuth (Google / Microsoft / Zoho)
    calendar_redirect_base: str = "https://termjobs.in"          # registered OAuth callback origin
    calendar_frontend_url: str = "https://termjobs.in/dashboard/hiring-manager"

    google_client_id: str = ""
    google_client_secret: str = ""
    microsoft_client_id: str = ""
    microsoft_client_secret: str = ""
    zoho_client_id: str = ""
    zoho_client_secret: str = ""

    # Telegram Bot Alerts
    telegram_bot_token: str = os.getenv("TELEGRAM_BOT_TOKEN", "")
    telegram_bot_username: str = os.getenv("TELEGRAM_BOT_USERNAME", "Termjobs_alertbot")

    # Hiring Manager Telegram AI Bot
    hm_telegram_bot_token: str = os.getenv("HM_TELEGRAM_BOT_TOKEN", "")
    hm_telegram_bot_username: str = os.getenv("HM_TELEGRAM_BOT_USERNAME", "Termjobs_hm_bot")


settings = Settings()
