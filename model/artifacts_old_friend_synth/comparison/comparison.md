| Model | Accuracy | Macro F1 | Fall sensitivity | Specificity | Fall precision | Fall F1 | Sensitivity, phone off | Specificity, phone off | Sensitivity, out of view | Specificity, out of view | ms / window | Size (KB) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Random Forest on hand-crafted thermal + IMU features | 0.667 | 0.691 | 0.895 | 0.997 | 0.993 | 0.941 | 0.177 | 0.953 | 0.907 | 0.996 | 11.32 | 10468.2 |
| 3D-CNN fusion (spatio-temporal convolution + 1D-CNN on IMU) | 0.729 | 0.752 | 0.820 | 0.990 | 0.971 | 0.890 | 0.878 | 0.877 | 0.801 | 0.995 | 1.47 | 939.4 |
| CNN + LSTM fusion (per-frame CNN, LSTM over time, CNN+LSTM on IMU) | 0.701 | 0.731 | 0.813 | 0.993 | 0.980 | 0.889 | 0.892 | 0.872 | 0.807 | 0.990 | 1.95 | 987.4 |

Test set: SYNTHETIC (pipeline check only), 3109 windows from people not used in training: synth_v2:16, synth_v2:17, synth_v2:18, synth_v2:19, synth_v2:20.
