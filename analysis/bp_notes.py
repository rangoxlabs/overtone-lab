"""THROWAWAY SPIKE. Note detection with Spotify's Basic Pitch -> JSON [[start_s, end_s, hz], ...]"""
import sys, json
import scipy.signal, scipy.signal.windows
scipy.signal.gaussian = scipy.signal.windows.gaussian  # removed from newer scipy; basic-pitch still calls it
from basic_pitch.inference import predict
from basic_pitch import ICASSP_2022_MODEL_PATH
_, _, events = predict(sys.argv[1], str(ICASSP_2022_MODEL_PATH) + ".onnx", onset_threshold=float(sys.argv[3]) if len(sys.argv) > 3 else 0.5,
                       frame_threshold=0.3, minimum_note_length=60, minimum_frequency=70, maximum_frequency=1400)
notes = sorted([float(s), float(e), 440.0 * 2 ** ((int(p) - 69) / 12)] for s, e, p, a, b in events)
json.dump(notes, open(sys.argv[2], "w"))
print(len(notes), "notes")
