Real recordings: 19 trials, 215 windows (../gptpack/seeds).

| Model | Accuracy (14 activities) | Fall sensitivity | Specificity | Fall precision | Fall F1 |
|---|---|---|---|---|---|
| cnn3d | 0.856 | 0.957 | 0.994 | 0.978 | 0.967 |
| cnn_gru | 0.772 | 0.891 | 1.000 | 1.000 | 0.943 |
| cnn_lstm | 0.888 | 0.913 | 0.994 | 0.977 | 0.944 |
| random_forest | 0.940 | 0.935 | 1.000 | 1.000 | 0.966 |
| transformer | 0.888 | 0.935 | 1.000 | 1.000 | 0.966 |

Per activity (share of windows classified correctly):

| Activity | cnn3d | cnn_gru | cnn_lstm | random_forest | transformer |
|---|---|---|---|---|---|
| fall_forward | 0.87 | 0.78 | 1.00 | 1.00 | 0.96 |
| fall_backward | 0.82 | 0.82 | 0.64 | 0.82 | 0.82 |
| fall_side | 0.92 | 0.50 | 0.75 | 1.00 | 0.50 |
| sit_quickly | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| bend_pick_up | 0.90 | 0.90 | 1.00 | 1.00 | 1.00 |
| kneel | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| walking | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| running | 1.00 | 0.84 | 1.00 | 0.95 | 0.95 |
| stumble_recover | 0.93 | 0.71 | 1.00 | 1.00 | 1.00 |
| jump | 0.76 | 0.65 | 1.00 | 0.82 | 1.00 |
| sit_on_floor | 0.92 | 0.75 | 0.92 | 0.92 | 0.92 |
| standing | 0.68 | 0.67 | 0.72 | 0.89 | 0.77 |
