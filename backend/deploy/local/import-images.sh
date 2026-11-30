#!/bin/sh
set -eu

if [ "$(podman exec podpond-local /bin/hostname)" != podpond-local ]; then
    echo "Expected the dedicated podpond-local K3s container." >&2
    exit 1
fi

local_ctr() {
    podman exec -i podpond-local /bin/ctr --address /run/k3s/containerd/containerd.sock --namespace k8s.io "$@"
}

if [ "$1" = "--archive" ]; then
    local_ctr images import - < "$2"
else
    archive=$(mktemp -t podpond-local-images.XXXXXX.tar)
    trap 'rm -f -- "$archive"' EXIT
    podman save --format docker-archive --multi-image-archive --output "$archive" "$@"
    local_ctr images import - < "$archive"
fi
