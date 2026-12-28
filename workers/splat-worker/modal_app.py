"""
Modal deploy for the splat worker (scales to zero).

  pip install modal
  modal deploy workers/splat-worker/modal_app.py

Then set on the Railway *worker* service:
  SPLAT_WORKER_URL=https://<your-modal-app>.modal.run
  SPLAT_WORKER_SECRET=<same secret as below>
"""

from pathlib import Path

import modal

ROOT = Path(__file__).parent

image = (
    modal.Image.from_dockerfile(ROOT / "Dockerfile", context_dir=ROOT)
    .pip_install("fastapi", "uvicorn")
)

app = modal.App("3dai-splat-worker")
secret = modal.Secret.from_name("3dai-splat-worker", required_keys=["SPLAT_WORKER_SECRET"])
volume = modal.Volume.from_name("3dai-splat-state", create_if_missing=True)


@app.function(
    image=image,
    gpu="L40S",
    timeout=60 * 60,
    secrets=[secret],
    volumes={"/data": volume},
    scaledown_window=60,
)
@modal.asgi_app()
def fastapi_app():
    from app import app as fastapi

    return fastapi
