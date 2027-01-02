package device

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/ElXreno/cscctl/internal/at"
)

type protocolFixtures struct {
	ParseInfoValid []struct {
		Name   string `json:"name"`
		Raw    string `json:"raw"`
		Model  string `json:"model"`
		CSC    string `json:"csc"`
		OMC    string `json:"omc"`
		Serial string `json:"serial"`
		IMEI   string `json:"imei"`
		SWVer  string `json:"swVer"`
	} `json:"parseInfoValid"`
	ParseInfoErrors []struct {
		Name      string   `json:"name"`
		Raw       string   `json:"raw"`
		WantParts []string `json:"wantParts"`
	} `json:"parseInfoErrors"`
	ClassifyResponseError []struct {
		Name     string `json:"name"`
		Raw      string `json:"raw"`
		HasError bool   `json:"hasError"`
		Specific bool   `json:"specific"`
	} `json:"classifyResponseError"`
	ParseCSCList []struct {
		Name string   `json:"name"`
		Raw  string   `json:"raw"`
		Want []string `json:"want"`
	} `json:"parseCSCList"`
	ParseADBStatus []struct {
		Name            string `json:"name"`
		Raw             string `json:"raw"`
		BlockATCmd      string `json:"blockATCmd"`
		AutoBlocker     string `json:"autoBlocker"`
		BCServiceFrozen bool   `json:"bcServiceFrozen"`
	} `json:"parseADBStatus"`
	ParsePoundCenter []struct {
		Name string `json:"name"`
		XML  string `json:"xml"`
		OK   bool   `json:"ok"`
		X    int    `json:"x"`
		Y    int    `json:"y"`
	} `json:"parsePoundCenter"`
}

func loadFixtures(t *testing.T) protocolFixtures {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "protocol", "testdata.json"))
	if err != nil {
		t.Fatalf("read testdata: %v", err)
	}
	var f protocolFixtures
	if err := json.Unmarshal(data, &f); err != nil {
		t.Fatalf("decode testdata: %v", err)
	}
	return f
}

func TestParseInfoRealDevice(t *testing.T) {
	f := loadFixtures(t)
	if len(f.ParseInfoValid) == 0 {
		t.Fatal("no parseInfoValid cases")
	}
	for _, tc := range f.ParseInfoValid {
		t.Run(tc.Name, func(t *testing.T) {
			info, err := ParseInfo(at.Response{Raw: tc.Raw})
			if err != nil {
				t.Fatalf("ParseInfo: %v", err)
			}
			for _, c := range []struct{ name, got, want string }{
				{"model", info.Model, tc.Model},
				{"csc", info.CSC, tc.CSC},
				{"omc", info.OMCCode, tc.OMC},
				{"serial", info.Serial, tc.Serial},
				{"imei", info.IMEI, tc.IMEI},
				{"swVer", info.SWVer, tc.SWVer},
			} {
				if c.got != c.want {
					t.Errorf("%s = %q, want %q", c.name, c.got, c.want)
				}
			}
		})
	}
}

func TestParseInfoErrors(t *testing.T) {
	f := loadFixtures(t)
	for _, tc := range f.ParseInfoErrors {
		t.Run(tc.Name, func(t *testing.T) {
			_, err := ParseInfo(at.Response{Raw: tc.Raw})
			if err == nil {
				t.Fatalf("ParseInfo(%q) returned nil error, want error", tc.Raw)
			}
			for _, part := range tc.WantParts {
				if !strings.Contains(err.Error(), part) {
					t.Errorf("error %q does not contain %q", err.Error(), part)
				}
			}
		})
	}
}

func TestClassifyResponseError(t *testing.T) {
	f := loadFixtures(t)
	for _, tc := range f.ClassifyResponseError {
		t.Run(tc.Name, func(t *testing.T) {
			err, specific := classifyResponseError(at.Response{Raw: tc.Raw})
			if (err != nil) != tc.HasError || specific != tc.Specific {
				t.Errorf("got (err=%v, specific=%v), want (hasError=%v, specific=%v)", err, specific, tc.HasError, tc.Specific)
			}
		})
	}
}

func TestParseCSCList(t *testing.T) {
	f := loadFixtures(t)
	for _, tc := range f.ParseCSCList {
		t.Run(tc.Name, func(t *testing.T) {
			got := parseCSCList(tc.Raw)
			if len(got) != len(tc.Want) {
				t.Fatalf("got %d codes (%v), want %d (%v)", len(got), got, len(tc.Want), tc.Want)
			}
			for _, want := range tc.Want {
				if !slices.Contains(got, want) {
					t.Errorf("expected %q in %v", want, got)
				}
			}
		})
	}
}

func TestParseADBStatus(t *testing.T) {
	f := loadFixtures(t)
	for _, tc := range f.ParseADBStatus {
		t.Run(tc.Name, func(t *testing.T) {
			st := parseADBStatus(tc.Raw)
			if st.BlockATCmd != tc.BlockATCmd || st.AutoBlocker != tc.AutoBlocker || st.BCServiceFrozen != tc.BCServiceFrozen {
				t.Errorf("got %+v, want BlockATCmd=%q AutoBlocker=%q BCServiceFrozen=%v", st, tc.BlockATCmd, tc.AutoBlocker, tc.BCServiceFrozen)
			}
		})
	}
}

func TestParsePoundCenter(t *testing.T) {
	f := loadFixtures(t)
	for _, tc := range f.ParsePoundCenter {
		t.Run(tc.Name, func(t *testing.T) {
			x, y, ok := parsePoundCenter(tc.XML)
			if ok != tc.OK || x != tc.X || y != tc.Y {
				t.Errorf("parsePoundCenter() = (%d, %d, %v), want (%d, %d, %v)", x, y, ok, tc.X, tc.Y, tc.OK)
			}
		})
	}
}

func TestParseUSBVIDPID(t *testing.T) {
	cases := []struct {
		id      string
		vid     string
		pid     string
		wantOK  bool
	}{
		{`USB\VID_04E8&PID_6860&MI_01\7&12345&0&0001`, "04E8", "6860", true},
		{`USB\VID_04e8&PID_6860&Modem\6&abc&0&0000`, "04E8", "6860", true},
		{`USB\VID_04e8&PID_6860\R5CT1234`, "04E8", "6860", true},
		{`SSUDMDM\0000`, "", "", false},
		{"", "", "", false},
	}
	for _, tc := range cases {
		vid, pid, ok := parseUSBVIDPID(tc.id)
		if ok != tc.wantOK || vid != tc.vid || pid != tc.pid {
			t.Errorf("parseUSBVIDPID(%q) = (%q, %q, %v), want (%q, %q, %v)", tc.id, vid, pid, ok, tc.vid, tc.pid, tc.wantOK)
		}
	}
}

func TestMergePorts(t *testing.T) {
	base := []Port{
		{Name: "COM3", Product: "Communications Port"},
		{Name: "COM5", VID: "04E8", PID: "6860", Product: "Samsung", IsSamsung: true},
	}
	extra := []Port{
		{Name: "com3", VID: "04E8", PID: "6860", Product: "Samsung Mobile USB Modem", IsSamsung: true},
		{Name: "COM5", VID: "04E8", PID: "6860", Product: "Duplicate", IsSamsung: true},
		{Name: "COM8", VID: "04E8", PID: "6860", Product: "Samsung Mobile USB Modem", IsSamsung: true},
	}
	got := mergePorts(base, extra)
	if len(got) != 3 {
		t.Fatalf("got %d ports (%+v), want 3", len(got), got)
	}
	if !got[0].IsSamsung || got[0].VID != "04E8" || got[0].Product != "Communications Port" {
		t.Errorf("enriched COM3 = %+v", got[0])
	}
	if got[1].Product != "Samsung" {
		t.Errorf("existing COM5 overwritten: %+v", got[1])
	}
	if got[2].Name != "COM8" || !got[2].IsSamsung {
		t.Errorf("appended COM8 = %+v", got[2])
	}
}
