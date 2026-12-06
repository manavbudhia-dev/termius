// Terminal colour schemes (original palettes + common community schemes).
const t = (name, bg, fg, cursor, sel, c) => ({ name, background: bg, foreground: fg, cursor, cursorAccent: bg, selectionBackground: sel,
  black: c[0], red: c[1], green: c[2], yellow: c[3], blue: c[4], magenta: c[5], cyan: c[6], white: c[7],
  brightBlack: c[8], brightRed: c[9], brightGreen: c[10], brightYellow: c[11], brightBlue: c[12], brightMagenta: c[13], brightCyan: c[14], brightWhite: c[15] });

export const THEMES = {
  'zeal-dark': t('Zeal Dark', '#0f1117', '#d8dee9', '#5eead4', '#2a3346', ['#1c2230', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#5eead4', '#c0caf5', '#414868', '#ff8fa3', '#b9f27c', '#ffc777', '#9ab8ff', '#d0b3ff', '#8ff5e4', '#ffffff']),
  'midnight': t('Midnight', '#090b10', '#c9d1d9', '#58a6ff', '#1f2a3d', ['#161b22', '#ff7b72', '#3fb950', '#d29922', '#58a6ff', '#bc8cff', '#39c5cf', '#b1bac4', '#6e7681', '#ffa198', '#56d364', '#e3b341', '#79c0ff', '#d2a8ff', '#56d4dd', '#f0f6fc']),
  'dracula': t('Dracula', '#282a36', '#f8f8f2', '#f8f8f2', '#44475a', ['#21222c', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#f8f8f2', '#6272a4', '#ff6e6e', '#69ff94', '#ffffa5', '#d6acff', '#ff92df', '#a4ffff', '#ffffff']),
  'solarized-dark': t('Solarized Dark', '#002b36', '#839496', '#93a1a1', '#073642', ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5', '#586e75', '#cb4b16', '#93a1a1', '#839496', '#657b83', '#6c71c4', '#93a1a1', '#fdf6e3']),
  'nord': t('Nord', '#2e3440', '#d8dee9', '#d8dee9', '#434c5e', ['#3b4252', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#88c0d0', '#e5e9f0', '#4c566a', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#8fbcbb', '#eceff4']),
  'monokai': t('Monokai', '#272822', '#f8f8f2', '#f8f8f0', '#49483e', ['#272822', '#f92672', '#a6e22e', '#f4bf75', '#66d9ef', '#ae81ff', '#a1efe4', '#f8f8f2', '#75715e', '#f92672', '#a6e22e', '#f4bf75', '#66d9ef', '#ae81ff', '#a1efe4', '#f9f8f5']),
  'gruvbox': t('Gruvbox', '#282828', '#ebdbb2', '#ebdbb2', '#504945', ['#282828', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#a89984', '#928374', '#fb4934', '#b8bb26', '#fabd2f', '#83a598', '#d3869b', '#8ec07c', '#ebdbb2']),
  'one-dark': t('One Dark', '#21252b', '#abb2bf', '#528bff', '#3e4451', ['#282c34', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#abb2bf', '#5c6370', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#ffffff']),
  'paper': t('Paper Light', '#fbfaf7', '#2b2b2b', '#1f6feb', '#d6e4ff', ['#2b2b2b', '#c4314b', '#2e7d32', '#a66a00', '#1f5fbf', '#8b3fa8', '#00838f', '#e0e0e0', '#6b6b6b', '#e0435c', '#3c9a41', '#c98500', '#3d7be0', '#a65cc4', '#139aa6', '#ffffff']),
  'matrix': t('Matrix', '#000800', '#33ff66', '#33ff66', '#0c3d17', ['#001a00', '#2fbf4a', '#33ff66', '#7dff9a', '#1f9e3a', '#4dd96b', '#66ffa3', '#a8ffbf', '#0b4d1a', '#3ddc5a', '#66ff8c', '#a3ffb8', '#2bc24d', '#70ff8f', '#99ffc2', '#e6ffe9']),
};
