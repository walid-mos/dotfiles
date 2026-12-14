#include <dirent.h>
#include <errno.h>
#include <limits.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

static volatile sig_atomic_t g_child_pid = -1;

static void forward_signal(int sig) {
    pid_t pid = (pid_t)g_child_pid;
    if (pid > 0) {
        kill(pid, sig);
    }
}

int main(void) {
    const char *home = getenv("HOME");
    if (!home || !*home) {
        fprintf(stderr, "pots-sync-launcher: HOME is not set\n");
        return 1;
    }

    char docs_path[PATH_MAX];
    char script_path[PATH_MAX];
    if (snprintf(docs_path, sizeof(docs_path), "%s/Documents/Pots", home) >= (int)sizeof(docs_path) ||
        snprintf(script_path, sizeof(script_path), "%s/.local/bin/pots-sync", home) >= (int)sizeof(script_path)) {
        fprintf(stderr, "pots-sync-launcher: path too long\n");
        return 1;
    }

    // Touch ~/Documents/Pots from the app bundle itself so macOS prompts for Documents-only access for PotsSync.
    DIR *dir = opendir(docs_path);
    if (!dir) {
        fprintf(stderr, "pots-sync-launcher: cannot open %s: %s\n", docs_path, strerror(errno));
        return 1;
    }
    closedir(dir);

    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = forward_signal;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);

    pid_t pid = fork();
    if (pid < 0) {
        perror("pots-sync-launcher: fork");
        return 1;
    }
    if (pid == 0) {
        char *argv[] = {"/bin/bash", script_path, "watch", NULL};
        execv("/bin/bash", argv);
        perror("pots-sync-launcher: execv");
        _exit(127);
    }

    g_child_pid = pid;
    int status = 0;
    while (waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) {
            return 1;
        }
    }
    if (WIFEXITED(status)) {
        return WEXITSTATUS(status);
    }
    return 1;
}
