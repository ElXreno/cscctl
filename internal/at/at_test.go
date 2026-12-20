package at

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestTerminated(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "protocol", "testdata.json"))
	if err != nil {
		t.Fatalf("read testdata: %v", err)
	}
	var fixtures struct {
		Terminated []struct {
			Name string `json:"name"`
			Raw  string `json:"raw"`
			Done bool   `json:"done"`
			OK   bool   `json:"ok"`
		} `json:"terminated"`
	}
	if err := json.Unmarshal(data, &fixtures); err != nil {
		t.Fatalf("decode testdata: %v", err)
	}
	if len(fixtures.Terminated) == 0 {
		t.Fatal("no terminated test cases loaded")
	}
	for _, tc := range fixtures.Terminated {
		t.Run(tc.Name, func(t *testing.T) {
			done, ok := terminated(tc.Raw)
			if done != tc.Done || ok != tc.OK {
				t.Errorf("terminated(%q) = (%v, %v), want (%v, %v)", tc.Raw, done, ok, tc.Done, tc.OK)
			}
		})
	}
}
