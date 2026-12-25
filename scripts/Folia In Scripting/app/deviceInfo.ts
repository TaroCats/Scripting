/**
 * Shared device-capability flags.
 *
 * On the foldable iPhone ("DUO", hardwareModel iPhone19,4) an unfolded screen shifts the page,
 * so chrome that mirrors the page's in-page back button needs a larger trailing inset — but
 * when the hinge is closed the device is a plain phone again.
 */
import { Device } from "scripting"

export const IS_DUO = Device.hardwareModel === "iPhone19,4"
