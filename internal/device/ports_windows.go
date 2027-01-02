//go:build windows

package device

import (
	"strings"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var devpkeyDeviceParent = windows.DEVPROPKEY{
	FmtID: windows.DEVPROPGUID{
		Data1: 0x4340a6c5,
		Data2: 0x93fa,
		Data3: 0x4706,
		Data4: [8]byte{0x97, 0x2c, 0x7b, 0x64, 0x80, 0x08, 0xa5, 0xa7},
	},
	PID: 8,
}

func appendExtraPorts(ports []Port) []Port {
	return mergePorts(ports, listWindowsModemPorts())
}

func listWindowsModemPorts() []Port {
	guids, err := windows.SetupDiClassGuidsFromNameEx("Modem", "")
	if err != nil {
		return nil
	}
	var ports []Port
	for _, g := range guids {
		ports = append(ports, listPortsForClassGUID(g)...)
	}
	return ports
}

func listPortsForClassGUID(g windows.GUID) []Port {
	devs, err := windows.SetupDiGetClassDevsEx(&g, "", 0, windows.DIGCF_PRESENT, 0, "")
	if err != nil {
		return nil
	}
	defer func() { _ = devs.Close() }()

	var ports []Port
	for i := 0; ; i++ {
		devData, err := devs.EnumDeviceInfo(i)
		if err != nil {
			break
		}
		portName := windowsModemPortName(devs, devData)
		if !strings.HasPrefix(strings.ToUpper(portName), "COM") || len(portName) <= 3 {
			continue
		}
		vid, pid := windowsDeviceVIDPID(devs, devData)
		ports = append(ports, Port{
			Name:      portName,
			VID:       vid,
			PID:       pid,
			Product:   windowsDeviceProduct(devs, devData),
			IsSamsung: vid == SamsungVID,
		})
	}
	return ports
}

func windowsModemPortName(devs windows.DevInfo, devData *windows.DevInfoData) string {
	candidates := []struct {
		keyType windows.DIREG
		value   string
	}{
		{windows.DIREG_DEV, "PortName"},
		{windows.DIREG_DRV, "AttachedTo"},
		{windows.DIREG_DRV, "PortName"},
	}
	for _, c := range candidates {
		if v := readDevRegString(devs, devData, c.keyType, c.value); v != "" {
			return v
		}
	}
	return ""
}

func readDevRegString(devs windows.DevInfo, devData *windows.DevInfoData, keyType windows.DIREG, name string) string {
	h, err := devs.OpenDevRegKey(devData, windows.DICS_FLAG_GLOBAL, 0, keyType, windows.KEY_READ)
	if err != nil {
		return ""
	}
	key := registry.Key(h)
	defer func() { _ = key.Close() }()

	v, _, err := key.GetStringValue(name)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(v)
}

func windowsDeviceProduct(devs windows.DevInfo, devData *windows.DevInfoData) string {
	for _, prop := range []windows.SPDRP{windows.SPDRP_FRIENDLYNAME, windows.SPDRP_DEVICEDESC} {
		v, err := devs.DeviceRegistryProperty(devData, prop)
		if err != nil {
			continue
		}
		if s, ok := v.(string); ok && strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

func windowsDeviceVIDPID(devs windows.DevInfo, devData *windows.DevInfoData) (string, string) {
	if id, err := devs.DeviceInstanceID(devData); err == nil {
		if vid, pid, ok := parseUSBVIDPID(id); ok {
			return vid, pid
		}
	}
	if v, err := devs.DeviceRegistryProperty(devData, windows.SPDRP_HARDWAREID); err == nil {
		if hwids, ok := v.([]string); ok {
			for _, id := range hwids {
				if vid, pid, ok := parseUSBVIDPID(id); ok {
					return vid, pid
				}
			}
		}
	}
	if v, err := windows.SetupDiGetDeviceProperty(devs, devData, &devpkeyDeviceParent); err == nil {
		if parent, ok := v.(string); ok {
			if vid, pid, ok := parseUSBVIDPID(parent); ok {
				return vid, pid
			}
		}
	}
	return "", ""
}
