"""Uvicorn ASGI 生产入口：uvicorn collab.asgi:app --host 127.0.0.1 --port 5052"""

from .server import create_app

app = create_app()
