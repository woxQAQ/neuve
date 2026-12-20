{
  lib,
  stdenvNoCC,
  buildGoModule,
  bun,
  git,
  writableTmpDirAsHomeHook,
  graphSource,
  revision,
}:
let
  version = (lib.importJSON ../apps/neuve-cli/package.json).version;
  graph = buildGoModule {
    pname = "neuve-graph";
    version = graphSource.rev;
    src = graphSource;
    proxyVendor = true;
    vendorHash = "sha256-bWD7sC/GLR+6OqiJAnrgetvLjvXP1opy5FIILGwCduk=";
    subPackages = [ "cmd/entire-graph" ];
    doCheck = false;
  };

  # Cache the registry entries, not Bun's machine-specific links. After a lockfile
  # update, use lib.fakeHash once and set outputHash to the reported hash.
  cache = stdenvNoCC.mkDerivation {
    pname = "neuve-bun-cache";
    inherit version;
    src = lib.fileset.toSource {
      root = ../.;
      fileset = lib.fileset.fileFilter (
        file:
        builtins.elem file.name [
          "bun.lock"
          "bunfig.toml"
          "package.json"
        ]
      ) ../.;
    };
    nativeBuildInputs = [
      bun
      writableTmpDirAsHomeHook
    ];
    dontFixup = true;
    buildPhase = ''
      install -Dm644 ${graphSource}/package.json apps/neuve-graph/package.json
      export BUN_INSTALL_CACHE_DIR="$TMPDIR/bun-cache"
      bun install --frozen-lockfile --ignore-scripts --no-progress --cpu='*' --os='*' --libc='*'
    '';
    installPhase = ''
      mkdir -p "$out"
      cd "$BUN_INSTALL_CACHE_DIR"
      cp -R --parents *@@@1 @*/*@@@1 "$out"
    '';
    outputHashMode = "recursive";
    outputHash = "sha256-6/Cy7Ly2wq9lczJIJHeZOk16imP1b8E0IZjhtXucr+0=";
  };
in
stdenvNoCC.mkDerivation {
  pname = "neuve";
  inherit version;
  src = ../.;
  nativeBuildInputs = [
    bun
    git
    writableTmpDirAsHomeHook
  ];
  # The installation manifest records the hashes of the finished executables.
  dontFixup = true;
  buildPhase = ''
    runHook preBuild
    # The desk rejects temporary paths in its bundle. The sandbox's /build
    # also occurs in ordinary URLs, so give the build its own directory.
    export TMPDIR="$(mktemp -d)"
    install -Dm644 ${graphSource}/package.json apps/neuve-graph/package.json
    BUN_INSTALL_CACHE_DIR=${cache} bun install --frozen-lockfile --ignore-scripts --no-progress --backend=copyfile
    bun apps/neuve-cli/scripts/build.ts --outfile "$TMPDIR/neuve"
    bun apps/neuve-cli/scripts/build-desk.ts --out "$TMPDIR/desk"
    runHook postBuild
  '';
  installPhase = ''
    runHook preInstall
    bun nix/install.ts "$out" "$TMPDIR/neuve" "${graph}/bin/entire-graph" \
      "$TMPDIR/desk" "${graphSource.rev}" "${revision}"
    install -Dm644 LICENSE "$out/share/neuve/notices/LICENSE"
    install -Dm644 THIRD_PARTY_NOTICES.md "$out/share/neuve/notices/THIRD_PARTY_NOTICES.md"
    install -Dm644 ${graphSource}/LICENSE "$out/share/neuve/notices/neuve-graph/LICENSE"
    runHook postInstall
  '';
  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    test "$("$out/bin/neuve" --version)" = "neuve ${version}"
    "$out/lib/neuve/entire-graph" version
    git init -q "$TMPDIR/repo"
    git -C "$TMPDIR/repo" -c user.name=Fixture -c user.email=test@example.invalid commit --allow-empty -qm "Initial commit"
    "$out/bin/neuve" setup --repo "$TMPDIR/repo" --agents none --no-skills
    test -f "$TMPDIR/repo/.git/neuve/setup/config.json"
    test -s "$out/lib/neuve/desk/desk.json"
    test -s "$out/share/neuve/skills/manifest.json"
    test -z "$(git -C "$TMPDIR/repo" status --porcelain)"
    runHook postInstallCheck
  '';
  passthru = { inherit cache graph; };
  meta = {
    description = "Local code reviews with Neuve and its review desk";
    homepage = "https://github.com/woxQAQ/neuve";
    license = lib.licenses.mit;
    mainProgram = "neuve";
  };
}
