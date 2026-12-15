from __future__ import annotations

from types import SimpleNamespace

import httpx
import pytest
from flask import Flask

from app.services import email as email_svc


def _app_with_settings(**kwargs) -> Flask:
    app = Flask(__name__)
    defaults = {
        "email_provider": "stdout",
        "resend_api_key": None,
        "email_from": "noreply@citywater.ca",
    }
    defaults.update(kwargs)
    app.config["SETTINGS"] = SimpleNamespace(**defaults)
    return app


def test_stdout_driver_logs_recipient_without_leaking_body_at_info(monkeypatch):
    info_messages: list[str] = []
    monkeypatch.setattr(
        email_svc.logger,
        "info",
        lambda msg, *args: info_messages.append(msg % args if args else str(msg)),
    )
    app = _app_with_settings(email_provider="stdout")
    with app.app_context():
        email_svc.send_invitation_email(
            to="newop@acme.io",
            accept_url="https://app.citywater.ca/accept-invitation/secret-token-123",
            tenant_name="Acme <Water> & Sewer",
        )
    assert any("newop@acme.io" in m for m in info_messages)
    assert all("secret-token-123" not in m for m in info_messages)


def test_resend_driver_falls_back_to_stdout_when_api_key_missing():
    app = _app_with_settings(email_provider="resend", resend_api_key=None)
    with app.app_context():
        driver = email_svc._driver()
        assert isinstance(driver, email_svc.StdoutDriver)


def test_resend_driver_posts_escaped_html_and_handles_http_errors(monkeypatch):
    captured: dict = {}

    class FakeResp:
        def __init__(self, fail: bool = False):
            self._fail = fail

        def raise_for_status(self):
            if self._fail:
                req = httpx.Request("POST", "https://api.resend.com/emails")
                resp = httpx.Response(500, request=req)
                raise httpx.HTTPStatusError("boom", request=req, response=resp)

    def fake_post(url, *, headers, json, timeout):
        captured["url"] = url
        captured["headers"] = headers
        captured["json"] = json
        captured["timeout"] = timeout
        return FakeResp(fail=False)

    monkeypatch.setattr(httpx, "post", fake_post)
    app = _app_with_settings(
        email_provider="resend",
        resend_api_key="re_test_key",
        email_from="ops@citywater.ca",
    )
    with app.app_context():
        email_svc.send_invitation_email(
            to="tech@acme.io",
            accept_url='https://app.citywater.ca/accept-invitation/tok"quote',
            tenant_name="<script>alert(1)</script>",
        )

    assert captured["url"] == "https://api.resend.com/emails"
    assert captured["headers"]["Authorization"] == "Bearer re_test_key"
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in captured["json"]["html"]
    assert "<script>" not in captured["json"]["html"]

    monkeypatch.setattr(httpx, "post", lambda *a, **kw: FakeResp(fail=True))
    with app.app_context(), pytest.raises(httpx.HTTPStatusError):
        email_svc.ResendDriver("re_test_key", "ops@citywater.ca").send(
            to="tech@acme.io",
            subject="Test",
            html="<p>hi</p>",
            text="hi",
        )
