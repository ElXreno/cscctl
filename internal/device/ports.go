package device

import (
	"fmt"
	"regexp"
	"strings"

	"go.bug.st/serial/enumerator"

	"github.com/ElXreno/cscctl/protocol"
)

var (
	SamsungVID       = protocol.Default.SamsungVID
	usbVIDPIDPattern = regexp.MustCompile(`(?i)VID_([0-9A-F]{4})&PID_([0-9A-F]{4})`)
)

type Port struct {
	Name      string
	VID       string
	PID       string
	Product   string
	IsSamsung bool
}

func ListPorts() ([]Port, error) {
	details, err := enumerator.GetDetailedPortsList()
	if err != nil {
		return nil, fmt.Errorf("enumerate serial ports: %w", err)
	}
	ports := make([]Port, 0, len(details))
	for _, d := range details {
		p := Port{Name: d.Name, Product: d.Product}
		if d.IsUSB {
			p.VID = strings.ToUpper(d.VID)
			p.PID = strings.ToUpper(d.PID)
			p.IsSamsung = p.VID == SamsungVID
		}
		ports = append(ports, p)
	}
	return appendExtraPorts(ports), nil
}

func parseUSBVIDPID(id string) (vid, pid string, ok bool) {
	m := usbVIDPIDPattern.FindStringSubmatch(id)
	if len(m) != 3 {
		return "", "", false
	}
	return strings.ToUpper(m[1]), strings.ToUpper(m[2]), true
}

func mergePorts(base, extra []Port) []Port {
	out := make([]Port, len(base))
	copy(out, base)
	byName := make(map[string]int, len(out))
	for i, p := range out {
		byName[strings.ToUpper(p.Name)] = i
	}
	for _, p := range extra {
		key := strings.ToUpper(p.Name)
		if idx, exists := byName[key]; exists {
			if out[idx].VID == "" && p.VID != "" {
				out[idx].VID = p.VID
				out[idx].PID = p.PID
				out[idx].IsSamsung = p.IsSamsung
			}
			if out[idx].Product == "" && p.Product != "" {
				out[idx].Product = p.Product
			}
			continue
		}
		byName[key] = len(out)
		out = append(out, p)
	}
	return out
}

func DetectSamsungPort() (string, error) {
	ports, err := ListPorts()
	if err != nil {
		return "", err
	}
	for _, p := range ports {
		if p.IsSamsung {
			return p.Name, nil
		}
	}
	return "", fmt.Errorf("no Samsung serial port found (USB VID %s); connect over USB with USB debugging enabled, or pass --port", SamsungVID)
}
