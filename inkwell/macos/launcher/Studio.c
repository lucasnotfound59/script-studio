// Isolated CPython launcher. Resolve only the signed standard library and
// extension modules next to this executable, regardless of the working folder.
#define PY_SSIZE_T_CLEAN
#include <Python.h>
#include <mach-o/dyld.h>
#include <limits.h>
#include <stdlib.h>
#include <string.h>

static void check(PyStatus status, PyConfig *config) {
    if (PyStatus_Exception(status)) {
        PyConfig_Clear(config);
        Py_ExitStatusException(status);
    }
}

static void add_path(PyConfig *config, const char *base, const char *name) {
    char path[PATH_MAX];
    int length = snprintf(path, sizeof path, "%s/%s", base, name);
    if (length < 1 || length >= (int)sizeof path) {
        fputs("Application path too long\n", stderr);
        exit(1);
    }
    wchar_t *decoded = Py_DecodeLocale(path, NULL);
    if (!decoded) {
        fputs("Cannot decode application path\n", stderr);
        exit(1);
    }
    PyStatus status = PyWideStringList_Append(&config->module_search_paths, decoded);
    PyMem_RawFree(decoded);
    check(status, config);
}

int main(int argc, char **argv) {
    char raw[PATH_MAX], path[PATH_MAX];
    uint32_t length = sizeof raw;
    if (_NSGetExecutablePath(raw, &length) != 0 || !realpath(raw, path)) return 1;
    for (int i = 0; i < 2; i++) {
        char *slash = strrchr(path, '/');
        if (!slash) return 1;
        *slash = 0;
    }
    PyPreConfig pre;
    PyPreConfig_InitIsolatedConfig(&pre);
    pre.utf8_mode = 1;
    PyStatus status = Py_PreInitialize(&pre);
    if (PyStatus_Exception(status)) Py_ExitStatusException(status);

    PyConfig config;
    PyConfig_InitIsolatedConfig(&config);
    config.parse_argv = 1;
    config.site_import = 0;
    config.write_bytecode = 0;
    config.module_search_paths_set = 1;
    check(PyConfig_SetBytesString(&config, &config.home, path), &config);
    check(PyConfig_SetBytesArgv(&config, argc, argv), &config);
    add_path(&config, path, "Resources/standard-library.zip");
    add_path(&config, path, "Frameworks");
    check(Py_InitializeFromConfig(&config), &config);
    PyConfig_Clear(&config);
    return Py_RunMain();
}
