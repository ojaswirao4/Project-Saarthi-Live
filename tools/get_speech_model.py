"""Downloads the offline models for the AI assistant (speech and understanding) (run once per computer):

  python tools/get_speech_model.py

- Whisper small (multilingual, quantised; the one used) and Whisper base (fallback) from huggingface.co/onnx-community → models/
- the Transformers.js library and its ONNX runtime from cdn.jsdelivr.net → vendor/transformers/
- Vosk (live typing while you speak): Indian English and Hindi models from alphacephei.com → models/vosk/,
  and its browser engine from cdn.jsdelivr.net → vendor/vosk/
- multilingual-e5-small (Microsoft) from huggingface.co/Xenova → models/, the assistant's understanding
About 550 MB (speech ~430 MB, understanding ~118 MB). Files already downloaded are skipped. models/ and vendor/ are kept out of git.
Python standard library only.
"""
import os
import shutil
import tarfile
import time
import urllib.request
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TJS = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.0.2/dist/'
FILES = [(f'https://huggingface.co/onnx-community/{m}/resolve/main/{f}', os.path.join(ROOT, 'models/onnx-community', m, f)) for m in ['whisper-small', 'whisper-base'] for f in [
    'config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json',
    'added_tokens.json', 'normalizer.json', 'vocab.json', 'merges.txt', 'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx']]
FILES += [(TJS + f, os.path.join(ROOT, 'vendor/transformers', f)) for f in ['transformers.min.js', 'ort-wasm-simd-threaded.jsep.wasm']]
FILES += [('https://cdn.jsdelivr.net/npm/vosk-browser@0.0.8/dist/vosk.js', os.path.join(ROOT, 'vendor/vosk/vosk.js'))]
# The assistant's "brain", offline in the browser: multilingual-e5-small (118 MB, Microsoft) understands the
# meaning of a command in English, Hindi or Hinglish
E5 = 'https://huggingface.co/Xenova/multilingual-e5-small/resolve/main/'
FILES += [(E5 + f, os.path.join(ROOT, 'models/Xenova/multilingual-e5-small', f)) for f in [
    'config.json', 'tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json', 'onnx/model_quantized.onnx']]
# the models come as .zip; the browser engine wants a .tar.gz of a folder named "model"
VOSK = [('vosk-model-small-en-in-0.4', 'en'), ('vosk-model-small-hi-0.22', 'hi')]


def fetch(url, dest):
    """Download url to dest (skipped if it is already there); returns the bytes downloaded."""
    rel = os.path.relpath(dest, ROOT)
    if os.path.isfile(dest) and os.path.getsize(dest) > 0:
        print(f'have {rel}')
        return 0
    print(f'get  {rel}', flush=True)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    for attempt in range(1, 4):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'saarthi-setup'})
            with urllib.request.urlopen(req, timeout=60) as r, open(dest + '.part', 'wb') as out:
                total, got, shown = int(r.headers.get('Content-Length') or 0), 0, -1
                while True:
                    chunk = r.read(1 << 16)
                    if not chunk:
                        break
                    out.write(chunk)
                    got += len(chunk)
                    pc = got * 100 // total if total else 0
                    if total > 5e6 and pc % 10 == 0 and pc != shown:
                        shown = pc
                        print(f'  {os.path.basename(dest)} {pc}% ({got / 1e6:.0f} of {total / 1e6:.0f} MB)', flush=True)
            os.replace(dest + '.part', dest)
            return got
        except OSError as e:
            if attempt == 3:
                raise
            print(f'  retrying ({e})')
            time.sleep(2)
    return 0


def main():
    n = 0
    for url, dest in FILES:
        n += fetch(url, dest)
    for name, code in VOSK:
        out = os.path.join(ROOT, 'models/vosk', f'{code}.tar.gz')
        if os.path.isfile(out):
            print(f'have {os.path.relpath(out, ROOT)}')
            continue
        tmp = os.path.join(ROOT, 'models/vosk', 'tmp-' + code)
        zpath = os.path.join(tmp, name + '.zip')
        n += fetch(f'https://alphacephei.com/vosk/models/{name}.zip', zpath)
        print(f'  packing {code}.tar.gz', flush=True)
        with zipfile.ZipFile(zpath) as z:
            z.extractall(tmp)
        os.rename(os.path.join(tmp, name), os.path.join(tmp, 'model'))
        with tarfile.open(out, 'w:gz') as t:
            t.add(os.path.join(tmp, 'model'), arcname='model')
        shutil.rmtree(tmp)
    print(f'Done: {n / 1e6:.0f} MB downloaded. The assistant now uses the offline speech models.')


if __name__ == '__main__':
    main()
