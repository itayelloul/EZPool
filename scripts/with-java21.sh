#!/bin/sh
# firebase-tools 15 emulators need Java 21+. Use Homebrew's keg-only openjdk@21 when present.
J21=/opt/homebrew/opt/openjdk@21
if [ -x "$J21/bin/java" ]; then export JAVA_HOME="$J21"; export PATH="$J21/bin:$PATH"; fi
exec "$@"
