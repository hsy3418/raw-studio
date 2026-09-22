"""Stdlib-only exec trampoline, invoked by absolute filename with -I -B -S.

Never import the service package: site hooks and its native decoders must not run
between creation of the fresh interpreter and installation of resource limits.
"""

import os
import sys


def main():
    try:
        import resource

        resource.setrlimit(resource.RLIMIT_CPU, (8, 10))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        node, worker, fd, format_name = sys.argv[1:]
        os.execv(node, [node, "--max-old-space-size=96", "--max-semi-space-size=8",
                        "--v8-pool-size=1", worker, "--fd", fd, "--format", format_name])
    except (ImportError, OSError, ValueError):
        # Never disclose filesystem paths, loader diagnostics, or environment.
        os.write(1, b'{"ok":false,"code":"unavailable","message":"Worker launch unavailable"}\n')


if __name__ == "__main__":
    main()
