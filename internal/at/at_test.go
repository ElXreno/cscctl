package at

import "testing"

func TestTerminated(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		done bool
		ok   bool
	}{
		{"ok", "AT+PRECONFG=2,INS\r\n+PRECONFG:2,OK\r\n\r\nOK\r\n", true, true},
		{"error", "AT+KSTRINGB=0,3\r\nERROR\r\n", true, false},
		{"cme_upper", "+CME ERROR: 100\r\n", true, false},
		{"cme_mixed_pacm_tok", "AT+DEBUGLVC=0,5\r\n+CME Error:PACM(AP),PROTECTED_NO_TOK\r\n", true, false},
		{"cme_mixed_pacm_slo", "AT+DEVCONINFO\r\n+CME Error:PACM(AP),NOT_ALLOWED_SLO\r\n", true, false},
		{"cms_mixed", "+CMS Error: 500\r\n", true, false},
		{"mode_switch_no_ok", "AT+SWATD=0\r\n[DR]: CHANGE TO DDEXE\r\n", false, false},
		{"echo_only", "+USB READY\r\nAT+DEVCONINFO\r\n", false, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			done, ok := terminated(tc.raw)
			if done != tc.done || ok != tc.ok {
				t.Errorf("terminated(%q) = (%v, %v), want (%v, %v)", tc.raw, done, ok, tc.done, tc.ok)
			}
		})
	}
}
