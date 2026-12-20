package protocol

import (
	_ "embed"
	"encoding/json"
)

//go:embed spec.json
var specJSON []byte

type Spec struct {
	SamsungVID       string   `json:"samsungVID"`
	BaudRate         int      `json:"baudRate"`
	CommandPauseMs   int      `json:"commandPauseMs"`
	CommandTimeoutMs int      `json:"commandTimeoutMs"`
	UnlockSequence   []string `json:"unlockSequence"`
	CSCListPaths     []string `json:"cscListPaths"`
	DialerPackage    string   `json:"dialerPackage"`
	DialerPoundID    string   `json:"dialerPoundID"`
	TestMenuPackage  string   `json:"testMenuPackage"`
	UIDumpRemotePath string   `json:"uiDumpRemotePath"`
}

var Default = mustLoad()

func mustLoad() Spec {
	var s Spec
	if err := json.Unmarshal(specJSON, &s); err != nil {
		panic("decode embedded protocol/spec.json: " + err.Error())
	}
	return s
}
