# dataz on Nix

## Add to NixOS system configuration

Add dataz as a flake input and include the package in `environment.systemPackages`.

### `flake.nix`

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

    dataz = {
      url = "github:Mfuon2/dataz";
      inputs.nixpkgs.follows = "nixpkgs"; # optional
    };
  };

  outputs = { self, nixpkgs, dataz, ... }: {
    nixosConfigurations.my-machine = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        ./configuration.nix
        {
          environment.systemPackages = [
            dataz.packages.x86_64-linux.dataz-desktop
          ];
        }
      ];
    };
  };
}
```

### Apply

```bash
sudo nixos-rebuild switch --flake .#my-machine
```

---

## Add via Home Manager

This method installs dataz for a specific user through [Home Manager](https://github.com/nix-community/home-manager).

> [!NOTE]
> The `inputs.nixpkgs.follows = "nixpkgs"` line is **optional**.
> It prevents Nix from downloading a second copy of nixpkgs, but it also makes
> dataz ineligible for the upstream binary cache (it will be built locally).
> Remove that line if you prefer to download a pre-built binary.

### `flake.nix` (standalone Home Manager)

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

    home-manager = {
      url = "github:nix-community/home-manager";
      inputs.nixpkgs.follows = "nixpkgs"; 
    };

    dataz = {
      url = "github:Mfuon2/dataz";
      inputs.nixpkgs.follows = "nixpkgs"; # optional
    };
  };

  outputs = { self, nixpkgs, home-manager, dataz, ... }: {
    homeConfigurations."youruser" = home-manager.lib.homeManagerConfiguration {
      pkgs = nixpkgs.legacyPackages.x86_64-linux;
      system = "x86_64-linux";
      modules = [
        {
          home.packages = [
            dataz.packages.x86_64-linux.dataz-desktop
          ];
        }
      ];
    };
  };
}
```

### `flake.nix` (NixOS + Home Manager as a NixOS module)

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

    home-manager = {
      url = "github:nix-community/home-manager";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    dataz = {
      url = "github:Mfuon2/dataz";
      inputs.nixpkgs.follows = "nixpkgs"; # optional
    };
  };

  outputs = { self, nixpkgs, home-manager, dataz, ... }: {
    nixosConfigurations.my-machine = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        ./configuration.nix
        home-manager.nixosModules.home-manager
        {
          home-manager.users.youruser = {
            home.packages = [
              dataz.packages.x86_64-linux.dataz-desktop
            ];
          };
        }
      ];
    };
  };
}
```

> Replace `youruser` with your actual Linux username and `my-machine` with your hostname.

### Apply (standalone)

```bash
home-manager switch --flake .#youruser
```

### Apply (NixOS module)

```bash
sudo nixos-rebuild switch --flake .#my-machine
```

---

## Development Shell

If you are contributing to dataz or building it from a local clone, the flake provides a fully configured development shell with Rust, Node.js, pnpm, and all GTK/WebKit system libraries:

```bash
git clone https://github.com/Mfuon2/dataz
cd dataz
nix develop
```

Inside the shell:

| Task | Command |
|---|---|
| Desktop app (Tauri) | `pnpm install && pnpm dev:tauri` |
| Web frontend only | `pnpm dev:web` |
| Web backend only | `pnpm dev:backend` |
| Release build | `pnpm tauri build` |

---

## Building from Source

Build the `dataz-desktop` package directly from the flake:

```bash
nix build github:Mfuon2/dataz#dataz-desktop
# or, from a local clone:
nix build .#dataz-desktop
```

The resulting binary is available at `./result/bin/dataz`.

---
