//go:build !windows

package proc

import (
	"os/exec"
	"syscall"
)

// HideWindow is a no-op on Unix platforms.
func HideWindow(_ *exec.Cmd) {}

// Detach places cmd in its own session so it survives parent exit.
func Detach(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Setsid = true
}
