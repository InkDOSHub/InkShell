;; item PY-EDIT: the packing step (wasmtime wizer) instantiates python.wasm, which imports the host's terminal functions (module "inksoc",
;; wasi.js); these stubs answer "not a terminal" (1) so the instance can start. Only used while packing the stdlib; the published file imports the real ones.
(module
  (func (export "tty_get") (param i32 i32) (result i32) i32.const 1)
  (func (export "tty_set") (param i32 i32) (result i32) i32.const 1)
  (func (export "tty_size") (param i32 i32) (result i32) i32.const 1))
