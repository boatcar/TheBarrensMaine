#!/usr/bin/env bash
set -euo pipefail

rm -rf dist
mkdir dist

for path in *; do
	case "$path" in
		The\ Barrens|admin|dist|scripts|supabase)
			continue
			;;
	esac

	cp -R "$path" dist/
done
