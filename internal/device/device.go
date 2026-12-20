package device

import (
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/ElXreno/cscctl/internal/at"
)

var UnlockSequence = []string{
	"AT+KSTRINGB=0,3",
	"AT+DUMPCTRL=1,0",
	"AT+DEBUGLVC=0,5",
	"AT+SWATD=0",
	"AT+ACTIVATE=0,0,0",
	"AT+SWATD=1",
	"AT+DEBUGLVC=0,5",
}

var (
	fieldPattern = regexp.MustCompile(`([A-Z0-9_]+)\(([^)]*)\)`)
	cscPattern   = regexp.MustCompile(`^[A-Z]{3}$`)
)

type Info struct {
	Model   string
	CSC     string
	OMCCode string
	Serial  string
	IMEI    string
	SWVer   string
	Fields  map[string]string
}

func ValidCSC(csc string) bool { return cscPattern.MatchString(csc) }

func ParseInfo(resp at.Response) (Info, error) {
	if err, _ := classifyResponseError(resp); err != nil {
		return Info{}, err
	}
	payload := devconPayload(resp)
	info := Info{Fields: map[string]string{}}
	matches := fieldPattern.FindAllStringSubmatch(payload, -1)
	for _, m := range matches {
		info.Fields[m[1]] = strings.TrimSpace(m[2])
	}
	info.Model = first(info.Fields, "MN", "MODEL", "MODEL_NAME")
	info.CSC = first(info.Fields, "PRD", "SALESCODE", "CSC")
	info.Serial = first(info.Fields, "SN", "SERIAL")
	info.IMEI = first(info.Fields, "IMEI")
	info.SWVer = first(info.Fields, "VER", "SW_VER", "SWVER")
	info.OMCCode = first(info.Fields, "OMCCODE", "OMC")
	if info.OMCCode == "" {
		info.OMCCode = omcFromVersion(info.Model, info.SWVer)
	}
	if info.Model == "" && info.CSC == "" && info.OMCCode == "" && info.Serial == "" && info.IMEI == "" && info.SWVer == "" {
		return Info{}, fmt.Errorf("no DEVCONINFO fields in response: %q", responseText(resp))
	}
	return info, nil
}

func responseLines(resp at.Response) []string {
	if len(resp.Lines) > 0 {
		return resp.Lines
	}
	fields := strings.FieldsFunc(resp.Raw, func(r rune) bool { return r == '\r' || r == '\n' })
	out := make([]string, 0, len(fields))
	for _, f := range fields {
		if f = strings.TrimSpace(f); f != "" {
			out = append(out, f)
		}
	}
	return out
}

func responseText(resp at.Response) string {
	return strings.Join(responseLines(resp), " | ")
}

func devconPayload(resp at.Response) string {
	var matched []string
	for _, line := range responseLines(resp) {
		if strings.HasPrefix(strings.ToUpper(line), "+DEVCONINFO:") {
			matched = append(matched, line)
		}
	}
	if len(matched) > 0 {
		return strings.Join(matched, "\n")
	}
	return resp.Raw
}

func classifyResponseError(resp at.Response) (error, bool) {
	var generic error
	for _, line := range responseLines(resp) {
		upper := strings.ToUpper(line)
		isErr := upper == "ERROR" || strings.HasPrefix(upper, "+CME ERROR") || strings.HasPrefix(upper, "+CMS ERROR")
		switch {
		case strings.Contains(upper, "NOT_ALLOWED_SLO"):
			return fmt.Errorf("phone screen is locked (%s): unlock your phone and try again", line), true
		case strings.Contains(upper, "PROTECTED_NO_TOK"):
			return fmt.Errorf("AT command blocked (%s): enable Developer options -> '3GPP AT commands' (requires reboot), or keep *#0*# open", line), true
		case isErr && generic == nil:
			generic = fmt.Errorf("modem rejected command: %s", line)
		}
	}
	return generic, false
}

func omcFromVersion(model, ver string) string {
	parts := strings.Split(ver, "/")
	if len(parts) < 2 {
		return ""
	}
	rest := strings.TrimPrefix(parts[1], strings.TrimPrefix(model, "SM-"))
	if len(rest) >= 3 && cscPattern.MatchString(rest[:3]) {
		return rest[:3]
	}
	return ""
}

func first(m map[string]string, keys ...string) string {
	for _, k := range keys {
		if v := m[k]; v != "" {
			return v
		}
	}
	return ""
}

type Changer struct {
	client *at.Client
	pause  time.Duration
}

func NewChanger(client *at.Client) *Changer {
	return &Changer{client: client, pause: 300 * time.Millisecond}
}

func (c *Changer) ReadInfo() (Info, error) {
	resp, err := c.client.Send("AT+DEVCONINFO")
	info, parseErr := ParseInfo(resp)
	if parseErr == nil {
		return info, nil
	}
	if err != nil && responseText(resp) == "" {
		return Info{}, err
	}
	return Info{}, parseErr
}

func (c *Changer) Unlock() {
	c.client.SendAll(UnlockSequence, c.pause)
}

func (c *Changer) SetCSC(csc string) error {
	if !ValidCSC(csc) {
		return fmt.Errorf("invalid CSC %q (must be 3 uppercase letters)", csc)
	}
	c.Unlock()
	var (
		reason      error
		hasSpecific bool
	)
	for _, cmd := range []string{"AT+PRECONFG=2," + csc, "AT+PRECONF=2," + csc} {
		resp, err := c.client.Send(cmd)
		if err == nil && resp.OK {
			return nil
		}
		if rerr, specific := classifyResponseError(resp); rerr != nil {
			if specific {
				reason = rerr
				hasSpecific = true
			} else if !hasSpecific && reason == nil {
				reason = rerr
			}
		}
		time.Sleep(c.pause)
	}
	if reason != nil {
		return fmt.Errorf("device did not accept CSC %s (tried PRECONFG and PRECONF): %w", csc, reason)
	}
	return fmt.Errorf("device did not accept CSC %s (tried PRECONFG and PRECONF)", csc)
}

func (c *Changer) Reboot() error {
	c.client.SendAll([]string{"AT+SWATD=0"}, c.pause)
	_, err := c.client.Send("AT+CFUN=1,1")
	return err
}

func PrintPlan(csc string, reboot bool) {
	fmt.Printf("Plan to set active CSC to %s (no data wipe):\n", csc)
	for _, cmd := range UnlockSequence {
		fmt.Printf("  %s\n", cmd)
	}
	fmt.Printf("  AT+PRECONFG=2,%s   (fallback: AT+PRECONF=2,%s)\n", csc, csc)
	if reboot {
		fmt.Println("  AT+SWATD=0")
		fmt.Println("  AT+CFUN=1,1")
	}
}
