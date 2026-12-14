#include <fcntl.h>
#include <stdio.h>
#include <sys/stdio.h>

int main(int argc, char **argv) {
    if (argc != 3) {
        fputs("Usage: noa-update-swap INSTALLED_BUNDLE OTHER_BUNDLE\n", stderr);
        return 64;
    }
    if (renameatx_np(AT_FDCWD, argv[1], AT_FDCWD, argv[2], RENAME_SWAP) != 0) {
        perror("atomically exchanging app bundles");
        return 1;
    }
    return 0;
}
