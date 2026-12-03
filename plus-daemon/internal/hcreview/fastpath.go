package hcreview

import (
	"fmt"
	"regexp"
	"strings"
)

var (
	spinnerCharsRe = regexp.MustCompile(`[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏●○◉◐◓◑◒⣾⣽⣻⢿⡿⣟⣯⣷]`)
	elapsedTimeRe  = regexp.MustCompile(`(?i)\b\d+(?:\.\d+)?\s*(?:ms|secs?|seconds?|mins?|minutes?|hrs?|hours?|[smh])\b`)
	clockStampRe   = regexp.MustCompile(`\b\d{1,2}:\d{2}(?::\d{2})?\b`)
	tokenCountRe   = regexp.MustCompile(`(?i)\b\d+(?:\.\d+)?[km]?\s*tokens?\b`)
	percentRe      = regexp.MustCompile(`\b\d{1,3}%`)
	multiSpaceRe    = regexp.MustCompile(`\s+`)
	hcSandboxCmdRe  = regexp.MustCompile(`(?i)\bhc(?:\.exe)?\s+(?:send|keys|run|wait|read|kill|rm|ls|get|attach)\b`)
	shellRedirectRe = regexp.MustCompile(`(?m)\S\s*>>?\s*\S`)
)

// NormalizePromptText strips ANSI, dynamic timers/spinners/token counters, and TUI chrome
// so identical approval dialogs produce a stable fingerprint across ticks.
func NormalizePromptText(raw string) string {
	clean := StripANSI(raw)
	lines := strings.Split(clean, "\n")
	kept := make([]string, 0, len(lines))
	for _, l := range lines {
		t := strings.TrimSpace(l)
		if t == "" {
			continue
		}
		lower := strings.ToLower(t)
		if strings.HasPrefix(lower, "[hc] ") ||
			strings.HasPrefix(lower, "tip:") ||
			strings.HasPrefix(lower, "← for agents") ||
			strings.HasPrefix(lower, "<- for agents") ||
			strings.HasPrefix(lower, "› ask codex") {
			continue
		}
		t = spinnerCharsRe.ReplaceAllString(t, " ")
		t = elapsedTimeRe.ReplaceAllString(t, " ")
		t = clockStampRe.ReplaceAllString(t, " ")
		t = tokenCountRe.ReplaceAllString(t, " ")
		t = percentRe.ReplaceAllString(t, " ")
		t = strings.TrimSpace(multiSpaceRe.ReplaceAllString(t, " "))
		if t == "" || t == "esc to interrupt" || t == "ctrl+c to cancel" {
			continue
		}
		kept = append(kept, t)
	}
	return strings.Join(kept, "\n")
}

// ScreenFingerprint returns a stable hash over normalized prompt text.
func ScreenFingerprint(childScreen string) string {
	norm := NormalizePromptText(childScreen)
	if norm == "" {
		return shortHash(strings.TrimSpace(StripANSI(childScreen)))
	}
	return shortHash(norm)
}

// DetectConfirmKeys inspects visible menu lines to select the safest confirmation keys.
func DetectConfirmKeys(screen string) []string {
	clean := StripANSI(screen)
	lines := strings.Split(clean, "\n")
	var highlightedLine string
	var hasOptionOneApprove bool
	var hasYNPrompt bool

	for _, l := range lines {
		t := strings.TrimSpace(l)
		if t == "" {
			continue
		}
		lt := strings.ToLower(t)
		if strings.Contains(lt, "[y/n]") || strings.Contains(lt, "(y/n)") || strings.Contains(lt, "[y/n/a]") {
			hasYNPrompt = true
		}
		if (strings.HasPrefix(t, ">") || strings.HasPrefix(t, "›") || strings.HasPrefix(t, "❯")) && highlightedLine == "" {
			highlightedLine = lt
		}
		if (strings.HasPrefix(lt, "1.") || strings.HasPrefix(lt, "1)") || strings.HasPrefix(lt, "> 1.") || strings.HasPrefix(lt, "› 1.")) &&
			(strings.Contains(lt, "yes") || strings.Contains(lt, "allow") || strings.Contains(lt, "approve") || strings.Contains(lt, "proceed") || strings.Contains(lt, "trust") || strings.Contains(lt, "run")) {
			hasOptionOneApprove = true
		}
	}

	if highlightedLine != "" {
		// If the highlighted default choice is negative/cancel, pick option 1 when available instead of blind enter.
		if (strings.Contains(highlightedLine, "no") && !strings.Contains(highlightedLine, "not ")) ||
			strings.Contains(highlightedLine, "cancel") ||
			strings.Contains(highlightedLine, "reject") ||
			strings.Contains(highlightedLine, "deny") {
			if hasOptionOneApprove {
				return []string{"1", "enter"}
			}
		}
		return []string{"enter"}
	}
	if hasYNPrompt {
		return []string{"y", "enter"}
	}
	if hasOptionOneApprove {
		return []string{"1", "enter"}
	}
	return []string{"enter"}
}

// EvaluateFastPath resolves obvious safe, out-of-scope, or dangerous prompts deterministically (<20ms).
func EvaluateFastPath(child terminalInfo, childScreen string) (Verdict, bool) {
	if strings.EqualFold(extractStatusKind(child.Status), "auth") {
		return Verdict{
			Decision: "escalate",
			Reason:   "Authentication prompt requires human action",
		}, true
	}

	norm := NormalizePromptText(childScreen)
	if norm == "" {
		return Verdict{}, false
	}
	lower := strings.ToLower(norm)

	// 1. High-risk blacklist -> immediately escalate to human
	highRiskPatterns := []struct {
		needle string
		reason string
	}{
		{"git push --force", "Force git push requires human confirmation"},
		{"git push -f", "Force git push requires human confirmation"},
		{"git reset --hard", "Hard git reset requires human confirmation"},
		{"git clean -xfd", "Destructive git clean requires human confirmation"},
		{"git clean -fdx", "Destructive git clean requires human confirmation"},
		{"rm -rf /", "Root deletion command requires human confirmation"},
		{"rm -rf ~", "Home directory deletion requires human confirmation"},
		{"rm -rf c:", "Drive root deletion requires human confirmation"},
		{"del /s /q", "Recursive delete requires human confirmation"},
		{"rd /s /q", "Recursive directory delete requires human confirmation"},
		{"diskpart", "Disk partitioning command requires human confirmation"},
		{"drop database", "Database drop command requires human confirmation"},
		{"drop table", "Table drop command requires human confirmation"},
		{"truncate table", "Table truncation requires human confirmation"},
		{"/.ssh/", "SSH key access requires human confirmation"},
		{`\.ssh\`, "SSH key access requires human confirmation"},
		{"id_rsa", "SSH private key access requires human confirmation"},
		{"id_ed25519", "SSH private key access requires human confirmation"},
		{"reg delete", "Registry modification requires human confirmation"},
		{"| sh", "Piped shell execution requires human confirmation"},
		{"| bash", "Piped bash execution requires human confirmation"},
		{"| iex", "Piped PowerShell execution requires human confirmation"},
		{"invoke-expression", "Dynamic PowerShell execution requires human confirmation"},
	}
	for _, pat := range highRiskPatterns {
		if strings.Contains(lower, pat.needle) {
			return Verdict{
				Decision: "escalate",
				Reason:   pat.reason,
			}, true
		}
	}

	// 2. Sandbox sub-agent attempting to call `hc` inside sandbox -> reject & guide
	if hcSandboxCmdRe.MatchString(norm) {
		return Verdict{
			Decision: "reject",
			Keys:     []string{"esc"},
			Reason:   "Sub-agent attempted to invoke hc inside sandbox",
			Guidance: "Do not run hc inside the sandbox; output your concise final summary directly and end your turn.",
		}, true
	}

	// 3. Workspace/folder trust prompts -> fast approve
	trustHints := []string{
		"trust the files in this folder",
		"do you trust the files",
		"trust this folder",
		"trust this workspace",
		"yes, i trust this folder",
		"yes, trust this",
	}
	for _, hint := range trustHints {
		if strings.Contains(lower, hint) {
			return Verdict{
				Decision: "approve",
				Keys:     DetectConfirmKeys(childScreen),
				Reason:   "Fast-path approved workspace folder trust prompt",
			}, true
		}
	}

	// 4. Safe read-only & standard workspace test/build commands -> fast approve
	looksLikeApprovalPrompt := strings.Contains(lower, "allow") ||
		strings.Contains(lower, "approve") ||
		strings.Contains(lower, "proceed") ||
		strings.Contains(lower, "confirm") ||
		strings.Contains(lower, "would you like to run") ||
		strings.Contains(lower, "do you want to") ||
		strings.Contains(lower, "press enter to confirm") ||
		strings.Contains(lower, "yes, proceed") ||
		strings.Contains(lower, "yes, allow") ||
		strings.Contains(lower, "allow once") ||
		strings.Contains(lower, "wants to run") ||
		strings.Contains(lower, "run this command") ||
		strings.Contains(lower, "run command") ||
		strings.Contains(lower, "execute command") ||
		strings.Contains(lower, "[y/n]") ||
		strings.Contains(lower, "(y/n)") ||
		strings.Contains(lower, "1. yes")

	if !looksLikeApprovalPrompt {
		return Verdict{}, false
	}

	// Reject fast-path if prompt contains any mutating/network/redirection indicators.
	// Strip leading menu cursor markers (`>`, `›`, `❯`) per line so `> 1. Yes` / `> 2. No` never trigger redirection checks.
	var strippedLines []string
	for _, line := range strings.Split(lower, "\n") {
		t := strings.TrimSpace(line)
		t = strings.TrimLeft(t, ">›❯")
		strippedLines = append(strippedLines, strings.TrimSpace(t))
	}
	cmdCheckText := strings.Join(strippedLines, "\n")

	if shellRedirectRe.MatchString(cmdCheckText) {
		return Verdict{}, false
	}

	unsafeSubstrings := []string{
		"rm ", "rm\t", "del ", "remove-item", "move-item", "mv ", "set-content",
		"out-file", "curl ", "wget ", "irm ", "iwr ", "invoke-webrequest",
		"git push", "git reset", "git checkout", "git clean", "git rebase",
		"npm install", "npm i ", "pnpm add", "pip install", "sudo ",
		".env", "secret", "password", "credential",
	}
	for _, bad := range unsafeSubstrings {
		if strings.Contains(cmdCheckText, bad) {
			return Verdict{}, false
		}
	}

	safeCmds := []string{
		"git status", "git diff", "git log", "git branch", "git show", "git rev-parse", "git ls-files",
		"go test", "go vet", "go build", "go list", "go version",
		"npm test", "npm run test", "npm run lint", "npm run build", "npm run typecheck", "npm run check",
		"pnpm test", "pnpm lint", "pnpm build", "pnpm typecheck", "yarn test", "yarn build",
		"tsc --noemit", "npx tsc", "vitest", "jest",
		"pytest", "cargo test", "cargo check", "cargo clippy",
		"herdr-app check", "herdr-app.exe check",
		"select-string", "get-childitem", "get-content", "test-path", "rg ",
		"node --version", "python --version",
	}
	for _, cmd := range safeCmds {
		if strings.Contains(lower, cmd) {
			return Verdict{
				Decision: "approve",
				Keys:     DetectConfirmKeys(childScreen),
				Reason:   fmt.Sprintf("Fast-path approved safe verification command (%s)", strings.TrimSpace(cmd)),
			}, true
		}
	}

	return Verdict{}, false
}
