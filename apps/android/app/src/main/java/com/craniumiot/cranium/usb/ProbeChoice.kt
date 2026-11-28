package com.craniumiot.cranium.usb

/**
 * Which J-Link the classic serial console opens (#348), kept apart from Android so the tests hold it: the
 * one the person chose, while it is still the same J-Link on the cable; the only one on the cable; or, with
 * more than one and none chosen, the question which. Never the first J-Link on the cable in place of a
 * choice, and never another one in place of the chosen one.
 */
sealed interface ProbeChoice {
    /** No J-Link on the cable. */
    data object None : ProbeChoice

    /** The chosen J-Link is no longer on the cable (unplugged, or plugged in again since). */
    data object Gone : ProbeChoice

    /** Open this one. */
    data class Use(val probe: UsbConsole.Probe) : ProbeChoice

    /** Ask the person which of these. */
    data class Ask(val probes: List<UsbConsole.Probe>) : ProbeChoice

    companion object {
        fun of(onCable: List<UsbConsole.Probe>, chosen: UsbConsole.Probe?): ProbeChoice = when {
            chosen != null -> onCable.firstOrNull { it.isSameAs(chosen) }?.let(::Use) ?: Gone
            onCable.isEmpty() -> None
            onCable.size == 1 -> Use(onCable.single())
            else -> Ask(onCable)
        }
    }
}
