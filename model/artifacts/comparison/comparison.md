| Model | Accuracy | Macro F1 | Fall sensitivity | Specificity | Fall F1 | Sensitivity, phone off | Specificity, phone off | Sensitivity, out of view | Specificity, out of view | Validation score | ms / window | Size (KB) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Random Forest on hand-crafted thermal + IMU features | 0.900 | 0.896 | 0.898 | 0.980 | 0.924 | 0.523 | 0.990 | 0.792 | 0.929 | 0.736 | 12.96 | 14550.7 |
| CNN + GRU fusion (per-frame CNN, GRU over time, CNN+GRU on IMU) | 0.797 | 0.812 | 0.929 | 0.992 | 0.955 | 0.796 | 0.977 | 0.969 | 0.750 | 0.846 | 4.58 | 882.0 |
| CNN + LSTM fusion (per-frame CNN, LSTM over time, CNN+LSTM on IMU) | 0.879 | 0.885 | 0.970 | 0.990 | 0.973 | 0.842 | 0.961 | 0.987 | 0.668 | 0.861 | 4.33 | 987.8 |
| 3D-CNN fusion (spatio-temporal convolution + 1D-CNN on IMU) | 0.874 | 0.880 | 0.979 | 0.988 | 0.977 | 0.811 | 0.985 | 0.989 | 0.858 | 0.890 | 2.3 | 939.7 |
| Transformer fusion (per-frame CNN and IMU tokens, self-attention over both) | 0.867 | 0.872 | 0.969 | 0.990 | 0.973 | 0.864 | 0.955 | 0.926 | 0.864 | 0.878 | 3.79 | 1553.4 |

Test set: generated trials of 4 simulated people not used in training or validation. See real_test.md for real recordings.
