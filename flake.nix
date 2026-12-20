{
  description = "Neuve code review CLI and standalone review desk";

  # Run with `nix run . -- --help`, or enter the source toolchain with `nix develop`.
  # The package builds Graph from its locked input. Source development uses the Git submodule.
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    # Git flake sources omit submodules. Keep this revision in sync with apps/neuve-graph.
    graph = {
      url = "github:NeuveAI/neuve-graph/bd99ee8f2a84d1cf0ac95f5e770ac368c0f2a576";
      flake = false;
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      graph,
    }:
    let
      eachSystem = nixpkgs.lib.genAttrs [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
      forPkgs = f: eachSystem (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forPkgs (pkgs: rec {
        neuve = pkgs.callPackage ./nix/package.nix {
          graphSource = graph;
          revision = self.rev or "";
        };
        default = neuve;
      });

      devShells = forPkgs (pkgs: {
        default = pkgs.mkShell {
          packages = with pkgs; [
            bun
            go
            git
            python3
          ];
        };
      });

      checks = eachSystem (system: {
        inherit (self.packages.${system}) neuve;
      });
      formatter = forPkgs (pkgs: pkgs.nixfmt);
    };
}
