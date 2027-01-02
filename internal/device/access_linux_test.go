//go:build linux

package device

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPortAccessible(t *testing.T) {
	f := filepath.Join(t.TempDir(), "dev")
	if err := os.WriteFile(f, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := PortAccessible(f); err != nil {
		t.Errorf("PortAccessible(0600) = %v, want nil", err)
	}
	if err := os.Chmod(f, 0o400); err != nil {
		t.Fatal(err)
	}
	if os.Geteuid() != 0 {
		if err := PortAccessible(f); err == nil {
			t.Errorf("PortAccessible(0400) = nil, want error")
		}
	}
}
