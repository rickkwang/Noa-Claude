import React from "react"
import { getAllowedSettingSources, setAllowedSettingSources } from "../src/bootstrap/state.js"

Object.assign(globalThis, { React })
// A developer's own .noa/settings.local.json, such as its sandbox settings, must not change test results.
setAllowedSettingSources(getAllowedSettingSources().filter((source) => source !== "localSettings"))
