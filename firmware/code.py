# CircuitPython joystick controller for Get Back to Earth
# Board: Raspberry Pi Pico 2 (CircuitPython for raspberry_pi_pico2)
# Copy this file onto the CIRCUITPY drive as code.py.
# Sends "x,y,button" about 100 times a second over USB serial.
#   x, y   = 0..1023 (about 512 when the stick is centered)
#   button = 1 while the thrust button or the joystick press is held, 0 otherwise
#
# Wiring (joystick module -> Pico):
#   GND -> GND        (physical pin 38)
#   +5V -> 3V3(OUT)   (physical pin 36)  use 3.3V, NOT 5V or VBUS
#   VRx -> GP26/ADC0  (physical pin 31)
#   VRy -> GP27/ADC1  (physical pin 32)
#   SW  -> GP15       (physical pin 20)
#
# Thrust button (12 mm tactile switch):
#   one leg -> GP14   (physical pin 19)
#   the DIAGONALLY opposite leg -> GND (physical pin 18)

import time
import board
import analogio
import digitalio

x_axis = analogio.AnalogIn(board.GP26)
y_axis = analogio.AnalogIn(board.GP27)

button = digitalio.DigitalInOut(board.GP15)
button.switch_to_input(pull=digitalio.Pull.UP)  # SW pulls to GND when pressed

thrust = digitalio.DigitalInOut(board.GP14)
thrust.switch_to_input(pull=digitalio.Pull.UP)  # pulls to GND when pressed


def read10(pin):
    # CircuitPython reports 0..65535; scale down to 0..1023
    return pin.value >> 6


while True:
    x = read10(x_axis)
    y = read10(y_axis)
    pressed = 1 if (not button.value or not thrust.value) else 0
    print("%d,%d,%d" % (x, y, pressed))
    time.sleep(0.01)
