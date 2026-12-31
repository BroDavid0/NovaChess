// Web Worker wrapper: loads Stockfish (wasm build). The emscripten loader in
// stockfish.js auto-detects the worker environment, loads engine-worker.wasm
// (resolved from this worker's own path), and wires UCI:
//   postMessage("<uci command>")  -> engine
//   onmessage = (e) => e.data     <- engine output lines
importScripts('stockfish.js');
