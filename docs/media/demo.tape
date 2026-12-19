# Records the free scripted demo. docs/media/README.md explains how to run it.
Output "recording.mp4"
Set Shell bash
Set FontFamily "Menlo"
Set FontSize 40
Set LineHeight 1.3
Set LetterSpacing 0
Set Width 2160
Set Height 2000
Set Padding 40
Set Framerate 30
Set CursorBlink false
Set Theme { "name": "Machina", "black": "#12161f", "red": "#ff7a85", "green": "#7ee2a8", "yellow": "#f5c97a", "blue": "#8fb8ff", "magenta": "#c9a3ff", "cyan": "#7fd9e6", "white": "#e8ebf1", "brightBlack": "#8c95a8", "brightRed": "#ff9aa3", "brightGreen": "#9cf0bf", "brightYellow": "#ffdc9b", "brightBlue": "#a3c7ff", "brightMagenta": "#dcc2ff", "brightCyan": "#9be8f2", "brightWhite": "#ffffff", "background": "#12161f", "foreground": "#e8ebf1", "selection": "#2b3550", "cursor": "#12161f" }

Hide
Type "clear; $MACHINA_ROOT/node_modules/.bin/tsx --tsconfig $MACHINA_ROOT/tsconfig.json $MACHINA_ROOT/src/cli/index.ts --demo"
Enter
Wait+Screen@30s /Run the demo/
Show
Sleep 1.5s
Enter
Wait+Screen@30s /Build it/
Sleep 2.5s
Enter
Wait+Screen@60s /App creation complete/
Sleep 2s
