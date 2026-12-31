//go:build oci

// Oracle OCI (thick) support.
//
// This file is only compiled with the `oci` build tag (currently released for Windows only):
// godror calls the Oracle client through CGO, so building needs the Instant Client SDK
// (headers + import libs); at run time only oci.dll is needed, found through the PATH DBX injects.
// The thin build (CGO_ENABLED=0, cross-platform) excludes this file and pulls in no native dependencies.
//
// Connection string building lives in oci_dsn.go (no build tag, covered by regular CI tests).

package main

import (
	"bytes"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"strings"
	"time"

	"github.com/godror/godror"
)

// ociBuildEnabled reports whether this binary includes OCI (thick) support.
func ociBuildEnabled() bool { return true }

func plDebugNativeOCINumber(text string) (interface{}, error) { return godror.Number(text), nil }

func plDebugNativeOCILobInput(value plDebugLobInput, binary bool) (interface{}, error) {
	if binary {
		return godror.Lob{Reader: bytes.NewReader(value.binary)}, nil
	}
	return godror.Lob{Reader: strings.NewReader(value.text), IsClob: true}, nil
}

func newPLDebugOCILobOutput(binary bool) (*plDebugLobOutput, error) {
	value := &godror.Lob{IsClob: !binary}
	return &plDebugLobOutput{bind: sql.Out{Dest: value}, read: func(limit int) ([]byte, error) {
		if value.Reader == nil {
			return nil, errors.New("non-NULL LOB reader missing")
		}
		data, err := io.ReadAll(io.LimitReader(value.Reader, int64(limit)+1))
		if len(data) > limit {
			if binary {
				return data[:limit], errPLDebugLobBudget
			}
			return []byte(plDebugOutputPrefix(string(data), limit)), errPLDebugLobBudget
		}
		return data, err
	}, release: func() error {
		if value.Reader == nil {
			return nil
		}
		closer, ok := value.Reader.(io.Closer)
		if !ok {
			return errors.New("LOB reader cannot confirm release")
		}
		return closer.Close()
	}}, nil
}

func newPLDebugOCIClobOutput() (*plDebugClobOutput, error) {
	value := new(godror.Lob)
	value.IsClob = true
	return &plDebugClobOutput{bind: sql.Out{Dest: value}, read: func() (string, error) {
		if value.Reader == nil {
			return "", errors.New("no CLOB capture was returned")
		}
		data, err := io.ReadAll(io.LimitReader(value.Reader, plDebugNativeOutputBytes+1))
		if len(data) > plDebugNativeOutputBytes {
			return plDebugOutputPrefix(string(data), plDebugNativeOutputBytes), errPLDebugOutputLimit
		}
		return string(data), err
	}, release: func() error {
		if closer, ok := value.Reader.(io.Closer); ok {
			return closer.Close()
		}
		return nil
	}}, nil
}

func configurePLDebugOCIStatement(stmt driver.Stmt) error {
	checker, ok := stmt.(driver.NamedValueChecker)
	if !ok {
		return errors.New("OCI statement cannot apply NoRetry")
	}
	err := checker.CheckNamedValue(&driver.NamedValue{Value: godror.NoRetry()})
	if errors.Is(err, driver.ErrRemoveArgument) {
		return nil
	}
	if err == nil {
		return errors.New("OCI statement did not consume NoRetry")
	}
	return err
}

func newPLDebugOCIConnector(params connectParams) (driver.Connector, error) {
	dsn, err := buildOCIDSN(params)
	if err != nil {
		return nil, err
	}
	config, err := godror.ParseDSN(dsn)
	if err != nil {
		return nil, err
	}
	config.StandaloneConnection = sql.NullBool{Bool: true, Valid: true}
	config.NoBreakOnContextCancel = true
	return godror.NewConnector(config), nil
}

// openOCIDB connects with godror (OCI thick mode).
//
// Pool settings match the thin path so the two drivers do not differ in session counts.
func openOCIDB(params connectParams) (*sql.DB, error) {
	dsn, err := buildOCIDSN(params)
	if err != nil {
		return nil, err
	}
	db, err := sql.Open("godror", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(4)
	db.SetMaxIdleConns(1)
	db.SetConnMaxLifetime(30 * time.Minute)
	return db, nil
}
