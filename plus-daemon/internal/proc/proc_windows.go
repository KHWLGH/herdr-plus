//go:build windows

package proc

import (
	"os/exec"
	"strconv"
	"syscall"
)

const (
	createNoWindow        = 0x08000000
	detachedProcess       = 0x00000008
	createNewProcessGroup = 0x00000200
)

// HideWindow configures cmd so Windows never flashes a console window.
func HideWindow(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
	cmd.SysProcAttr.CreationFlags |= createNoWindow
}

// Detach configures cmd to survive parent exit as a background daemon without a console window.
func Detach(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
	cmd.SysProcAttr.CreationFlags |= createNoWindow | detachedProcess | createNewProcessGroup
}

// KillTree terminates cmd and any child processes it spawned (important for .cmd/.ps1 wrappers on Windows).
func KillTree(cmd *exec.Cmd) {
	if cmd == nil || cmd.Process == nil {
		return
	}
	pid := cmd.Process.Pid
	if pid > 0 {
		tk := exec.Command("taskkill", "/PID", strconv.Itoa(pid), "/T", "/F")
		HideWindow(tk)
		_ = tk.Run()
	}
	_ = cmd.Process.Kill()
}
