# Only interactive Zsh sessions use the picker. Scripts still find the official executable.
function agy-original {
    "$HOME/.local/bin/agy" "$@"
}

function agy {
    local launcher="$HOME/Applications/Antigravity Aieyes.app/Contents/Resources/cli"
    if [[ ! -x "$launcher" ]]; then
        agy-original "$@"
        return
    fi
    "$launcher" "$@"
}
