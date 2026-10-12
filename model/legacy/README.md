# First version of the training pipeline (kept for the report)

The original single-model pipeline: `architecture.py` (the small CNN+LSTM), `train.py`,
`evaluate.py` and `convert_tflite.py`. It was replaced by `model/models.py` + `model/compare.py`,
which train and compare three models and save them where the dashboard loads them.
Nothing in the running system uses these files.

    python -m model.legacy.train        # still runs, writes model/artifacts/best_model.keras
