"""Email, for one thing only: "forgot your password" links."""
import smtplib
import ssl
import time
from email.message import EmailMessage

import config


def send(to, subject, text):
    """Returns "sent" or "outbox"."""
    msg = EmailMessage()
    msg["From"], msg["To"], msg["Subject"] = config.MAIL_FROM, to, subject
    msg.set_content(text)
    if config.SMTP_HOST:
        with smtplib.SMTP(config.SMTP_HOST, config.SMTP_PORT, timeout=15) as s:
            s.starttls(context=ssl.create_default_context())
            if config.SMTP_USER:
                s.login(config.SMTP_USER, config.SMTP_PASSWORD)
            s.send_message(msg)
        return "sent"
    box = config.DATA_DIR / "outbox"
    box.mkdir(parents=True, exist_ok=True)
    safe = "".join(ch if ch.isalnum() or ch in "@.-_" else "_" for ch in to)
    (box / f"{time.strftime('%Y%m%d-%H%M%S')}-{safe}.eml").write_bytes(bytes(msg))
    return "outbox"
