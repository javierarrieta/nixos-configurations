# Adds `fermion` (see ./default.nix) to a package set, so home configs can say
# pkgs.fermion instead of importing a path. Applied to every home configuration
# in flake.nix; the definition is lazy and only evaluated by hosts that
# actually reference it, so the Linux hosts are unaffected.
final: prev: {
  fermion = final.callPackage ./default.nix { };
}
