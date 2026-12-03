package climodels

import (
	"testing"
)

func TestParseAgyModelsOutput(t *testing.T) {
	raw := `Fetching available models...
gemini-4-neon-high	Gemini 4 Neon (High)
gemini-4-carbon-low	Gemini 4 Carbon (Low)
gemini-pro-orchestrator-neon	Orchestrator (Neon)
`
	opts := ParseAgyModelsOutput(raw)
	if len(opts) != 3 {
		t.Fatalf("expected 3 models, got %d: %+v", len(opts), opts)
	}
	if opts[0].ID != "gemini-4-neon-high" || opts[0].Label != "Gemini 4 Neon (High)" || opts[0].Fast {
		t.Fatalf("unexpected opts[0]: %+v", opts[0])
	}
	if opts[1].ID != "gemini-4-carbon-low" || !opts[1].Fast {
		t.Fatalf("expected gemini-4-carbon-low to be marked Fast: %+v", opts[1])
	}

	deduped, def := dedupAndMarkDefault(opts, "Orchestrator (Neon)")
	if def != "gemini-pro-orchestrator-neon" {
		t.Fatalf("expected default display name to resolve to ID gemini-pro-orchestrator-neon, got %q", def)
	}
	if !deduped[2].Default {
		t.Fatalf("expected opts[2] to be marked Default: %+v", deduped[2])
	}
}

func TestParseCodexModelsAndConfig(t *testing.T) {
	toml := `
model_reasoning_effort = "xhigh"
model_catalog_json = "magpie-models.json"
model = "shuaiapi-gpt/gpt-6.2-sol"

[desktop]
model = "ignored-section-model"
`
	m, catPath := ParseCodexConfigTOML(toml)
	if m != "shuaiapi-gpt/gpt-6.2-sol" || catPath != "magpie-models.json" {
		t.Fatalf("unexpected toml parse: model=%q cat=%q", m, catPath)
	}

	rawJSON := []byte(`{
		"models": [
			{
				"slug":"shuaiapi-gpt/gpt-6.2-sol",
				"display_name":"GPT-6.2 Sol",
				"description":"via magpie",
				"visibility":"list",
				"default_reasoning_level":"xhigh",
				"supported_reasoning_levels":[
					{"effort":"low"},
					{"effort":"medium"},
					{"effort":"high"},
					{"effort":"xhigh"},
					{"effort":"low"}
				]
			},
			{"slug":"gpt-5-mini","display_name":"GPT-5 Mini","visibility":"list"},
			{"slug":"hidden-dev","display_name":"Hidden Dev","visibility":"hide"}
		]
	}`)
	opts, err := ParseCodexModelsJSON(rawJSON)
	if err != nil {
		t.Fatalf("ParseCodexModelsJSON failed: %v", err)
	}
	if len(opts) != 2 {
		t.Fatalf("expected 2 visible codex models, got %d: %+v", len(opts), opts)
	}
	if opts[0].DefaultReasoningEffort != "xhigh" || len(opts[0].ReasoningEfforts) != 4 || opts[0].ReasoningEfforts[3] != "xhigh" {
		t.Fatalf("expected deduplicated reasoning efforts on codex model, got %+v", opts[0])
	}
	if !opts[1].Fast {
		t.Fatalf("expected gpt-5-mini to be marked Fast")
	}

	deduped, def := dedupAndMarkDefault(opts, m)
	if def != "shuaiapi-gpt/gpt-6.2-sol" || !deduped[0].Default {
		t.Fatalf("expected codex default marked, got def=%q opts=%+v", def, deduped)
	}
}

func TestParseClaudeSettingsAndDedup(t *testing.T) {
	raw := []byte(`{
		"model": "shuaiapi-claude/claude-opus-5-5[1m]",
		"effortLevel": "xhigh",
		"modelPicker": {
			"options": [
				{"label": "Claude Fable 5.2 [1M]", "model": "any/claude-fable-5-2[1M][1m]", "description": "via magpie"},
				{"label": "GPT-6.2 Astra", "model": "shuaiapi-gpt/gpt-6.2-astra", "description": "via magpie"}
			]
		},
		"modelSettings": {
			"sonnet": {"effortLevel": "high"}
		}
	}`)
	opts, def := ParseClaudeSettings(raw)
	if def != "shuaiapi-claude/claude-opus-5-5[1m]" {
		t.Fatalf("unexpected default: %q", def)
	}
	if opts[0].DefaultReasoningEffort != "xhigh" || len(opts[0].ReasoningEfforts) < 4 {
		t.Fatalf("expected Claude reasoning effort metadata, got %+v", opts[0])
	}
	opts = append(opts,
		ModelOption{ID: "sonnet", Label: "Sonnet (default alias)"},
		ModelOption{ID: "opus", Label: "Opus"},
		ModelOption{ID: "haiku", Label: "Haiku", Fast: true},
	)
	deduped, resolved := dedupAndMarkDefault(opts, def)
	if resolved != def {
		t.Fatalf("unexpected resolved default: %q", resolved)
	}
	// Ensure "sonnet" was deduplicated and kept richer label
	sonnetCount := 0
	var sonnetLabel string
	for _, o := range deduped {
		if o.ID == "sonnet" {
			sonnetCount++
			sonnetLabel = o.Label
		}
	}
	if sonnetCount != 1 || sonnetLabel != "Sonnet (default alias)" {
		t.Fatalf("expected deduplicated sonnet with richer label, count=%d label=%q", sonnetCount, sonnetLabel)
	}
}
