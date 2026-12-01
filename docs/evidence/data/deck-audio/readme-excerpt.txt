# README.md at 83ba90ce (the same on main at 257d4a06), lines 70-72, 91-92 and 121-122, the Power Budget row of the Raspberry Pi
# (line 141) and the Hardware BOM rows Raspberry Pi, Touchscreen, USB-A to USB-C cable and USB-C power supply (lines 162-165)
| Power | 5.1 V / 3 A USB-C wall supply into the Raspberry Pi 4. The Pi powers the 7-inch display, and its USB ports power the FLX4, the music drive and (planned) the nRF7002 DK. No battery in the MVP. |
| Processors | Raspberry Pi 4 (2 GB): Mixxx, the touchscreen UI and audio. nRF5340 on the nRF7002 DK: Wi-Fi through the nRF7002, Bluetooth LE, MCUboot and TF-M secure boot, signed OTA updates and Memfault. |
| Peripherals | Pioneer DDJ-FLX4 over USB (MIDI control plus its built-in sound card, so audio leaves through the FLX4’s RCA master output and headphone jack), the 7-inch 800 x 480 DSI touchscreen, a USB drive for the music library, and on the DK an 8 MB external flash for the update slot and two buttons. |
| HW 03 | Deck Interface | USB-C female port, 2 USB-A female ports, and a 7-inch 800 x 480 capacitive touchscreenREVISION - 2 pressbutton functionality originally desired for emergency debug processes. Since made redundant by case allowing access to the 7002DK’s reset as well as fleet management operations. | Complete |
| HW 04 | Wired Audio Outputs | Audio shall play through the controller’s built-in sound card (on the FLX4, the RCA master output and the 3.5 mm headphone jack), so the MVP adds no audio hardware. Dual XLR outputs should be added in a later revision. | Complete - see block diagram. Dual XLR not possible with final board choice |
| HW 03 | Deck Interface | USB-C female port, 2 buttons, 2 USB-A female ports, and a 7-inch 800 x 480 capacitive touchscreen |
| HW 04 | Wired Audio Outputs | Audio shall play through the controller’s built-in sound card (on the FLX4, the RCA master output and the 3.5 mm headphone jack), so the MVP adds no audio hardware. Dual XLR outputs should be added in a later revision. |
| Raspberry Pi 4 (2 GB) running Mixxx | USB-C supply | 600 | 1,400 | Raspberry Pi’s typical bare-board figure is 600 mA; a Pi 4 has been measured above 1,400 mA under full four-core load |
| Raspberry Pi | Raspberry Pi 4 Model B, 2 GB RAM | Raspberry Pi Ltd, SC0193 | CanaKit, PI4-2GB | 1 | \$67.50 | \$67.50 |
| Touchscreen | Hosyond 7-inch IPS capacitive DSI display, 800 x 480 | Hosyond, 7 Inch Touchscreen IPS DSI Display | Amazon, B0D3QB7X4Z | 1 | \$38.99 | \$38.99 |
| USB-A to USB-C cable | USB 2.0 data and power cable, 150 mm | CviLux USA, DH-20M50054 | DigiKey, 2987-DH-20M50054-ND | 1 | \$1.32 | \$1.32 |
| USB-C power supply | Official US wall supply, 5.1 V / 3 A, 1.5 m cord | Raspberry Pi Ltd, SC0218 | Adafruit, 4298 | 1 | \$8.74 | \$6.99 |
