import tensorflow as tf
from config import MODEL_DIR


def main():
    model = tf.keras.models.load_model(MODEL_DIR / "best_model.keras")
    converter = tf.lite.TFLiteConverter.from_keras_model(model)
    converter.optimizations = [tf.lite.Optimize.DEFAULT]  # quantize for edge speed
    converter.target_spec.supported_ops = [
        tf.lite.OpsSet.TFLITE_BUILTINS,
        tf.lite.OpsSet.SELECT_TF_OPS,   # lets the LSTM layers convert
    ]
    converter._experimental_lower_tensor_list_ops = False
    tflite_model = converter.convert()

    out_path = MODEL_DIR / "model.tflite"
    out_path.write_bytes(tflite_model)
    print(f"saved {out_path}  ({len(tflite_model) / 1024:.1f} KB)")


if __name__ == "__main__":
    main()