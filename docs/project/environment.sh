set -eu
SUDO=; [ "$(id -u)" -eq 0 ] || SUDO=sudo
$SUDO apt-get update
$SUDO apt-get install -y jq git python3 python3-venv python3-websockets build-essential curl
# Node 22.12 or later: the panel's Vite needs it (extras/joystick/package.json).
node_ok() { node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 12) ? 0 : 1)' 2>/dev/null; }
if ! node_ok; then
  curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup_22.sh
  $SUDO bash /tmp/nodesource_setup_22.sh
  $SUDO apt-get install -y nodejs
fi
python3 -m venv ~/.platformio/penv
~/.platformio/penv/bin/pip install 'platformio==6.1.19'
# Last line: its status is the script's.
command -v jq && node_ok && node --version && ~/.platformio/penv/bin/pio --version
