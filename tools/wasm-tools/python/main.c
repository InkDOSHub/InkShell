/* InkShell python3 (items 84, 86, PY-NUMPY): CPython's own main (Programs/python.c) plus Pillow's C modules linked in
   (WASI has no dlopen): PIL._imaging, PIL._imagingft (FreeType), PIL._webp, PIL._imagingmath, PIL._imagingmorph
   as built-in modules. With -DINK_NUMPY (python3-sci) NumPy's C modules are built in the same way (-DINK_NUMPY2: NumPy 2.x names). -DINK_NO_PIL = no Pillow. */
#include <Python.h>

#ifndef INK_NO_PIL
PyMODINIT_FUNC PyInit__imaging(void);
PyMODINIT_FUNC PyInit__imagingft(void);
PyMODINIT_FUNC PyInit__webp(void);
PyMODINIT_FUNC PyInit__imagingmath(void);
PyMODINIT_FUNC PyInit__imagingmorph(void);
#endif
#ifdef INK_NUMPY
PyMODINIT_FUNC PyInit__multiarray_umath(void);
PyMODINIT_FUNC PyInit__umath_linalg(void);
#ifdef INK_NUMPY2 /* PY-SCI-313: NumPy 2.x (numpy._core, C++ pocketfft) */
PyMODINIT_FUNC PyInit__pocketfft_umath(void);
#else
PyMODINIT_FUNC PyInit__pocketfft_internal(void);
#endif
PyMODINIT_FUNC PyInit__bounded_integers(void);
PyMODINIT_FUNC PyInit__common(void);
PyMODINIT_FUNC PyInit__generator(void);
PyMODINIT_FUNC PyInit__mt19937(void);
PyMODINIT_FUNC PyInit__pcg64(void);
PyMODINIT_FUNC PyInit__philox(void);
PyMODINIT_FUNC PyInit__sfc64(void);
PyMODINIT_FUNC PyInit_bit_generator(void);
PyMODINIT_FUNC PyInit_mtrand(void);
#endif
/* item PY-EDIT: _lzma (CPython's own _lzmamodule.c over liblzma) and readline (python/readline.c: the REPL's line editor) */
#ifndef INK_LZMA_BUILTIN /* PY-FAST2: CPython 3.13 built here has _lzma in its own module table */
PyMODINIT_FUNC PyInit__lzma(void);
#endif
PyMODINIT_FUNC PyInit_readline(void);

int main(int argc, char **argv) {
#ifndef INK_NO_PIL
    PyImport_AppendInittab("PIL._imaging", PyInit__imaging);
    PyImport_AppendInittab("PIL._imagingft", PyInit__imagingft);
    PyImport_AppendInittab("PIL._webp", PyInit__webp);
    PyImport_AppendInittab("PIL._imagingmath", PyInit__imagingmath);
    PyImport_AppendInittab("PIL._imagingmorph", PyInit__imagingmorph);
#endif
#ifdef INK_NUMPY
#ifdef INK_NUMPY2
    PyImport_AppendInittab("numpy._core._multiarray_umath", PyInit__multiarray_umath);
    PyImport_AppendInittab("numpy.fft._pocketfft_umath", PyInit__pocketfft_umath);
#else
    PyImport_AppendInittab("numpy.core._multiarray_umath", PyInit__multiarray_umath);
    PyImport_AppendInittab("numpy.fft._pocketfft_internal", PyInit__pocketfft_internal);
#endif
    PyImport_AppendInittab("numpy.linalg._umath_linalg", PyInit__umath_linalg);
    PyImport_AppendInittab("numpy.random._bounded_integers", PyInit__bounded_integers);
    PyImport_AppendInittab("numpy.random._common", PyInit__common);
    PyImport_AppendInittab("numpy.random._generator", PyInit__generator);
    PyImport_AppendInittab("numpy.random._mt19937", PyInit__mt19937);
    PyImport_AppendInittab("numpy.random._pcg64", PyInit__pcg64);
    PyImport_AppendInittab("numpy.random._philox", PyInit__philox);
    PyImport_AppendInittab("numpy.random._sfc64", PyInit__sfc64);
    PyImport_AppendInittab("numpy.random.bit_generator", PyInit_bit_generator);
    PyImport_AppendInittab("numpy.random.mtrand", PyInit_mtrand);
#endif
#ifndef INK_LZMA_BUILTIN
    PyImport_AppendInittab("_lzma", PyInit__lzma);
#endif
    PyImport_AppendInittab("readline", PyInit_readline);
    return Py_BytesMain(argc, argv);
}
