"""Darwin memory sampler for this benchmark process and its direct children."""
import ctypes as C

lib = C.CDLL("/usr/lib/libproc.dylib")
def memory(pid):
    info = (C.c_uint64 * 12)()
    if lib.proc_pid_rusage(pid, 0, C.byref(info)) != 0:
        return (0, 0)
    return int(info[8]), int(info[9])

def children(pid):
    buf = (C.c_int * 64)()
    n = lib.proc_listchildpids(pid, buf, C.sizeof(buf))
    return [p for p in buf if p > 0] if n > 0 else []

