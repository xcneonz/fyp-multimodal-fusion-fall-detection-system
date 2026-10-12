| Model | Accuracy | Macro F1 | Fall sensitivity | Specificity | Fall precision | Fall F1 | Sensitivity, phone off | Specificity, phone off | ms / window | Size (KB) |
|---|---|---|---|---|---|---|---|---|---|---|
| Random Forest on hand-crafted thermal + IMU features | 0.680 | 0.710 | 0.905 | 0.997 | 0.992 | 0.946 | 0.175 | 0.957 | 11.93 | 10546.3 |
| CNN + LSTM fusion (per-frame CNN, LSTM over time, CNN+LSTM on IMU) | 0.610 | 0.624 | 0.767 | 0.986 | 0.958 | 0.852 | 0.912 | 0.852 | 3.0 | 714.3 |
| 3D-CNN fusion (spatio-temporal convolution + 1D-CNN on IMU) | 0.662 | 0.673 | 0.801 | 0.982 | 0.948 | 0.868 | 0.820 | 0.875 | 1.85 | 796.4 |

Test set: SYNTHETIC (pipeline check only), 3109 windows from people not used in training: synth_v2:16, synth_v2:17, synth_v2:18, synth_v2:19, synth_v2:20.
