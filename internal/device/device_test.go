package device

import (
	"slices"
	"testing"

	"github.com/ElXreno/cscctl/internal/at"
)

func TestParseInfoRealDevice(t *testing.T) {
	raw := "AT+DEVCONINFO\r\n+DEVCONINFO: MN(SM-S938B);BASE(UNKNOWN);" +
		"VER(S938BXXU0AAAA/S938BOXM0AAAA/S938BXXU0AAAA/S938BXXU0AAAA);" +
		"HIDVER(S938BXXU0AAAA/S938BOXM0AAAA/S938BXXU0AAAA/S938BXXU0AAAA);" +
		"MNC(00,);MCC(000,);PRD(EUX);AID();CC(NL);OMCCODE();SN(R0000000000);" +
		"IMEI(000000000000000);UN(00000000000000000000);PN(,);CON(AT,MTP);" +
		"LOCK(NONE);LIMIT(FALSE);SDP(RUNTIME);HVID(Data:196609)\r\n\r\nOK\r\n"

	info, err := ParseInfo(at.Response{Raw: raw})
	if err != nil {
		t.Fatalf("ParseInfo: %v", err)
	}
	for _, c := range []struct{ name, got, want string }{
		{"model", info.Model, "SM-S938B"},
		{"csc", info.CSC, "EUX"},
		{"omc", info.OMCCode, "OXM"},
		{"serial", info.Serial, "R0000000000"},
		{"imei", info.IMEI, "000000000000000"},
	} {
		if c.got != c.want {
			t.Errorf("%s = %q, want %q", c.name, c.got, c.want)
		}
	}
}

func TestParseCSCList(t *testing.T) {
	raw := "single/ACR\nsingle/EUX\nsingle/XXV\nsingle/CAU\nsingle/EUX\njunk\nsingle/TOOLONG\n"
	got := parseCSCList(raw)
	for _, want := range []string{"ACR", "EUX", "XXV", "CAU"} {
		if !slices.Contains(got, want) {
			t.Errorf("expected %q in %v", want, got)
		}
	}
	if slices.Contains(got, "TOOLONG") {
		t.Errorf("did not expect TOOLONG in %v", got)
	}
	if n := len(got); n != 4 {
		t.Errorf("expected 4 unique codes, got %d: %v", n, got)
	}
}

func TestParseADBStatus(t *testing.T) {
	st := parseADBStatus("0\n---\n0\n")
	if st.BlockATCmd != "0" || st.AutoBlocker != "0" {
		t.Errorf("got %+v, want BlockATCmd=0 AutoBlocker=0", st)
	}
	st = parseADBStatus("1\n---\nnull\n")
	if st.BlockATCmd != "1" || st.AutoBlocker != "" {
		t.Errorf("got %+v, want BlockATCmd=1 AutoBlocker=''", st)
	}
}

func TestParsePoundCenter(t *testing.T) {
	dump := `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" resource-id="com.samsung.android.dialer:id/star" bounds="[108,2120][516,2416]" />
  <node index="2" resource-id="com.samsung.android.dialer:id/pound" bounds="[924,2120][1332,2416]" />
</hierarchy>`
	x, y, ok := parsePoundCenter(dump)
	if !ok || x != 1128 || y != 2268 {
		t.Errorf("parsePoundCenter() = (%d, %d, %v), want (1128, 2268, true)", x, y, ok)
	}
	if _, _, ok := parsePoundCenter("<hierarchy></hierarchy>"); ok {
		t.Errorf("expected ok=false on empty dump")
	}
}
