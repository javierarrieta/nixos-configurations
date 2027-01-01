{
  config,
  pkgs,
  lib,
  userOptions,
  piPkg,
  agentSkills,
  ...
}:

let
  # The pi package is gated on `!configOnly` (those hosts get the binary from the
  # workspace image) while everything else here is gated on `piEnable`. The two
  # flags differ because the coder workspaces run pi without Nix providing it;
  # see the `piEnable` note below.
  configOnly = userOptions.configOnly or false;

  # ---- pi coding agent -------------------------------------------------
  # Extracted from this machine's ~/.pi/agent on 2026-09-25.
  #
  # Why the agent config is written by an activation step rather than
  # `home.file`: the two files it owns have opposite requirements, and treating
  # them alike is what broke pi on the titan workspaces.
  #
  #   settings.json  pi writes this itself -- /model, `pi install`, the
  #                  compaction and retry toggles all end in a writeFileSync --
  #                  so it has to stay writable. It is merged: declared keys
  #                  win, pi's own keys survive.
  #   models.json    pi only reads this one (/model reloads it, docs/models.md).
  #                  Nothing writes it, so it is a plain symlink into the store
  #                  and therefore read-only.
  #
  # The rule both follow: nothing gets rewritten without saying so. The merge
  # names the keys it overwrote and keeps the copy it replaced; the link refuses
  # an edit at the moment it is attempted instead of silently at the next switch.
  # A writable file that activation overwrites quietly is the worst of both --
  # that is how a hand-edited models.json looked fixed for hours and then
  # reverted, with no error anywhere.
  #
  # Deliberately NOT declared:
  #   * lastChangelogVersion -- pi's own runtime bookkeeping.
  #   * ~/.pi/agent/auth.json -- holds the real openrouter/google API keys.
  #     Never render it from Nix and never commit it; keep using `pi login`
  #     (or wire sops-nix's homeManagerModules if it must be declarative).
  #   * trust.json -- per-checkout project trust, resolved at runtime.
  #
  # Extensions are declared, and linked like models.json: pi reads them and never
  # writes them, so a hand-edit of ~/.pi/agent/extensions/*.ts was drift a switch
  # would not mention. See `piExtensionNames` below.
  jsonFormat = pkgs.formats.json { };

  # Per-host overrides live in that host's userOptions.nix under `pi`.
  piCfg = userOptions.pi or { };

  # Opt a host out of pi entirely with `pi.enable = false` in its
  # userOptions.nix. Why the flag exists: upstream's flake publishes no
  # binary cache, so every host compiles the npm workspace from source, and
  # that build fetches its npm tarballs at build time. On a network that will
  # not serve registry.npmjs.org (oracle's returns 403 for
  # @anthropic-ai/sandbox-runtime) the whole home generation becomes
  # unbuildable. A host that will never run pi should opt out rather than
  # depend on a working npm egress; the flag drops the package, the
  # vendored skills and the agent config together, so nothing pi-shaped is
  # left behind. configOnly hosts are unaffected: they never took the
  # package, and they leave this flag alone.
  piEnable = piCfg.enable or true;

  # Remote endpoints the operator treats as zero-data-retention: the provider keeps
  # no copy of the prompt and cannot be compelled to produce one.
  #
  # PROVENANCE, recorded 2026-12-23 because the operator could not remember where
  # the original four ids came from. opencode publishes the policy at
  # https://opencode.ai/docs/console/models/#privacy and it says the opposite of
  # what this list used to claim. Verbatim: "Our providers follow a zero-retention
  # policy and do not use your data for model training, with the following
  # exceptions". Zero retention is the DEFAULT for opencode-hosted models, and the
  # exceptions are enumerated by *upstream vendor*, not by model:
  #
  #   retained 30 days     OpenAI, Anthropic, xAI
  #   retained <= 55 days  Google (abuse monitoring)
  #   per Mistral's ZDR    Mistral
  #   never ZDR            Seedream 5.5
  #   retained ~30 days    Batches, even for models whose regular requests are ZDR
  #   free / trial tiers   Big Pickle, Muse Ember 1.1 (+Free), Tidepool Alpha
  #                         Free, Nemotron 3.5 Lightning and Super VL Free --
  #                         logged, or used to improve the model
  #
  # So the four retaining models the design doc named as its motivation --
  # claude-haiku-5-5, gpt-6-luna, gemini-4-argon, grok-4.7 -- are exactly the
  # Anthropic / OpenAI / Google / xAI exceptions. That half was read correctly.
  # The ZDR half was never enumerated: these four are a subset of roughly twenty
  # zero-retention opencode-go models, and look like "the models we happen to
  # route to" rather than a classification.
  #
  # Two consequences worth stating plainly:
  #
  #   (a) This list means "the zero-retention endpoints we actually route to".
  #       It is NOT a claim about which opencode-go models are ZDR -- that is a
  #       much larger set following from the vendor rule above, and enumerating
  #       it here would just be a second list to rot.
  #   (b) There is no machine-readable retention flag to derive this from. The
  #       public catalog was checked on 2026-12-23 (curl
  #       https://opencode.ai/inference/v1/models -- HTTP 200, 187 KB, 38
  #       opencode-go entries) and carries no retention field on any entry, nor
  #       does pi's cached copy in ~/.pi/agent/models-store.json. Design doc open
  #       item 12.5 asked for one; it still does not exist, so this stays a
  #       hand-maintained assertion.
  #
  # The policy is also enforced upstream, not here. The Go FAQ: "By default, Go
  # blocks paid endpoints that train on your requests, and an owner or admin can
  # change that in Settings > Privacy". That Console toggle is the real control;
  # this list is a narrower second layer over it, and the toggle can silently
  # widen what the account will accept.
  #
  # This list is what `scripts/pi-secret-guard-tests.sh` checks the compaction
  # extension's SUMMARIZERS against, so it is a boundary for *background
  # summarisation* whether or not the models also appear in the picker. Do not
  # repurpose it as the picker scope: the two were merged until 2026-12-23 and
  # that coupling made it impossible to change what the operator sees in /model
  # without either editing a retention assertion or tripping the test.
  #
  # Design doc, including what this narrowing does not enforce:
  # docs/superpowers/specs/2026-12-02-pi-secret-provider-routing-design.md
  piZdrRemoteModels = [
    "opencode-go/kimi-k3"
    "opencode-go/kimi-k3.1-pro"
    "opencode-go/glm-5.3"
    "opencode-go/qwen4-max"
    # Added 2026-12-23: it entered the picker scope in this commit and DeepSeek is
    # not one of the exceptions above, so it is zero-retention by opencode's own
    # policy. The first id here that is both routed to and verified against the
    # published terms rather than asserted.
    "opencode-go/deepseek-v4.1-flash"
  ];

  # The remote models offered in the /model picker and the Ctrl+P cycle, on top of
  # the derived local patterns. Replaced the previous `++ piZdrRemoteModels` on
  # 2026-12-23 at the operator's request, which also restored the three models
  # ~/.pi/agent/settings.json.pre-hm carried before the ZDR narrowing landed.
  #
  # Retention status of these three, checked against the providers' own published
  # policy on 2026-12-23. They are a *preference* list, and being on it claims
  # nothing -- but the three differ, so it is worth recording which is which:
  #
  #   opencode-go/deepseek-v4.1-flash
  #       Zero-retention by opencode's published default; DeepSeek is not one of
  #       the enumerated exceptions. Also in piZdrRemoteModels above now.
  #
  #   openrouter/mistralai/mistral-5-flash, -nano
  #       ZDR-*capable*, not ZDR-by-default, and this is the part that is easy to
  #       get wrong. Both model ids appear on OpenRouter's public ZDR endpoint
  #       list (curl https://openrouter.ai/api/v1/endpoints/zdr -- 1196 rows,
  #       checked 2026-12-23) but only under the tag `mistral/zdr`. Each model
  #       also serves a `mistral/contributor` endpoint that is NOT on that list
  #       and is roughly 25% cheaper (flash: $0.084/M vs $0.105/M prompt).
  #       OpenRouter routes on price by default, so an ordinary request is
  #       expected to land on the contributor endpoint, not the ZDR one.
  #
  #       Enforcement is a setting, not a property of the model id. See
  #       "Enabling ZDR" below before relying on either of these two.
  #
  #       Note also that the per-model endpoints API reports `data_policy: null`
  #       and `zdr: null` for both endpoints, so the ZDR endpoint list is the only
  #       machine-readable source -- the model record itself cannot tell you.
  #
  # HOW OPENROUTER CLASSIFIES DATA (three tiers, not two)
  #
  #   ZDR                 no routine storage of prompts or responses after
  #                       processing; not trained on
  #   Safety Retention    may retain prompts and responses from *any* request,
  #                       flagged or not, solely to detect/investigate abuse;
  #                       not trained on
  #   Retention+Training  may be stored and used for training
  #
  # "Not trained on" and "not retained" are different properties, and a model can
  # be the first without being the second. ZDR is the strictest tier. Reference:
  # https://openrouter.ai/docs/guides/features/zdr
  #
  # ZDR is not "no storage at all", and two carve-outs are easy to miss:
  #
  #   * CSAM screening. The ZDR page carries a notice, still marked "planned"
  #     when read on 2026-12-23, for a change dated 2026-10-27: OpenRouter will
  #     screen ALL inference traffic, ZDR included, for CSAM in flight, and
  #     flagged content may be retained for human review and legal preservation.
  #     The notice says it does not permit general retention or training, but
  #     "ZDR" as described there is not an absence-of-retention guarantee.
  #   * Implicit prompt caching is not treated as retention, so endpoints that
  #     cache in memory stay eligible under ZDR.
  #
  # AND IT DOES NOT COVER TOOLS. Verbatim: "ZDR enforcement only applies to
  # provider routing for inference requests. It does not apply to plugins and
  # tools you choose to enable, such as web search." That reaches this host
  # directly -- pi-web-access is in the `packages` list below -- so a ZDR setting
  # says nothing about where a web search query goes. One tool-level rule does
  # exist: when ZDR is enforced, the Web Search and Web Fetch server tools and
  # the Web Search plugin reject the Firecrawl engine.
  #
  # WHEN ZDR IS ENFORCED, you choose whether Safety Retention endpoints are also
  # allowed, and that choice exists only for the two groups where such endpoints
  # exist today: Google, and All other models. "Allow Safety Retention" admits
  # them; "ZDR only" excludes them, and the docs warn "some models may be
  # unavailable". Self-serve accounts default to Allow Safety Retention,
  # enterprise to ZDR only. The two Mistral ids are on the ZDR endpoint list
  # itself, so they stay eligible either way -- this setting is not what decides
  # them. It is worth knowing anyway, because the Google half bites hard: from
  # 2026-10-18 Google requires Safety Retention for Vertex-served models, so
  # "ZDR only" makes most Google models unavailable.
  #
  # ENABLING ZDR IN OPENROUTER -- four levers, and they compose as an OR
  #
  #   1. Account, per model group. https://openrouter.ai/settings/privacy has its
  #      own toggle for each of five groups: Anthropic (first-party only --
  #      Bedrock and Vertex stay available), OpenAI (first-party only -- Azure
  #      stays), Google (AI Studio only), SpaceXSI (non-ZDR endpoints removed,
  #      the ZDR one stays), and "All other models" (everything else).
  #      Both Mistral ids fall under "All other models", and the docs explicitly
  #      recommend this group for exactly this situation: enforce ZDR there while
  #      leaving first-party Anthropic/OpenAI/Google endpoints unrestricted. That
  #      is the narrowest lever that covers these two, and it is why the account
  #      route needs no repo change.
  #   2. Guardrail, per API key. Fields `enforce_zdr_anthropic`,
  #      `enforce_zdr_openai`, `enforce_zdr_google`, `enforce_zdr_xai`,
  #      `enforce_zdr_other`, plus `allow_safety_retention_google` /
  #      `allow_safety_retention_other`. A guardrail can only be stricter than
  #      the account -- if the account is ZDR only, a guardrail cannot allow
  #      Safety Retention. This is the right lever for a shared key: it pins the
  #      policy to the credential rather than to the account. Note the legacy
  #      `enforce_zdr` field is deprecated; its value is copied into whichever
  #      per-group fields the request leaves unset, so set the per-group ones.
  #   3. Per request: `provider.zdr: true` in the OpenRouter request body.
  #   4. Per model in pi -- this one works, and it is the only lever that can be
  #      declared in this repo. pi exposes OpenRouter's routing preferences as a
  #      `compat` field on a model (docs/models-configuration.md: "Sent as the
  #      provider field in the OpenRouter API request body"), and `zdr` is one of
  #      its keys (dist/core/model-config.d.ts, `compat.openRouterRouting`). So:
  #
  #        compat.openRouterRouting = { zdr = true; };
  #
  #      on the openrouter model entry in `piModels.providers` would make every
  #      request for that model ZDR-enforced. It is NOT set here. Two reasons, and
  #      they are different in kind:
  #
  #      a. `openrouter` is a pi BUILT-IN provider, absent from this file's
  #         `providers`. Reaching its models means declaring the provider here,
  #         which means re-declaring `baseUrl` and an `apiKey` -- and the real key
  #         lives in ~/.pi/agent/auth.json, deliberately outside git. Declaring a
  #         provider to set one boolean would put a credential path in this repo.
  #      b. Turning it on is a policy decision about where prompts go, and it is
  #         the operator's to make, not a side effect of a picker change.
  #
  #      Lever 1 or 2 is therefore the recommended route: both apply to pi's
  #      existing requests with no repo change and no credential in git.
  #
  #      Note the direction of travel: the per-request `zdr` parameter, and by
  #      extension lever 4, can only turn enforcement ON. It cannot turn off an
  #      account-wide or guardrail setting. So setting it is safe; unsetting it is
  #      not something any request can do.
  #
  # CHECKING WHETHER A GIVEN ENDPOINT IS ZDR
  #
  #   curl https://openrouter.ai/api/v1/endpoints/zdr
  #
  # returns the public ZDR endpoint list (1196 rows on 2026-12-23). Match on
  # `model_id` and check the `tag`: a model can appear under a ZDR tag and still
  # serve a non-ZDR endpoint, which is exactly the mistral/zdr vs
  # mistral/contributor situation above. Per-provider default policies are in the
  # provider logging table
  # (https://openrouter.ai/docs/guides/privacy/provider-logging).
  #
  # WHY THESE TWO ARE NOT IN piZdrRemoteModels
  #
  # Deliberate, as of 2026-12-23. They are in the picker because the operator asked
  # for them, not because they are ZDR. piZdrRemoteModels is the retention
  # assertion and the summariser boundary; putting an id there claims it was
  # verified. These are ZDR-capable but not ZDR-enforced, so until lever 1 or 2 is
  # turned on they do not belong in that list. Add them there once enforcement is
  # actually on -- not before.
  #
  # Adding to this list needs no terms-reading; adding to piZdrRemoteModels does,
  # and the two decisions are independent.
  #
  # Scope only, and never a boundary: the picker toggles to `all` and reaches
  # every endpoint pi can reach (see the enabledModels comment below).
  piScopedRemoteModels = [
    "opencode-go/deepseek-v4.1-flash"
    "openrouter/mistralai/mistral-5-flash"
    "openrouter/mistralai/mistral-5-nano"
  ];

  piSettings = {
    theme = "dark";
    defaultProvider = "llm01-halogen";
    defaultModel = "halogen-current";
    # pi's own default is "medium"; the operator wants high on startup.
    defaultThinkingLevel = "high";
    compaction = {
      enabled = true;
      # Compaction triggers at contextWindow - reserveTokens. This is a global
      # pi setting applied to every model/provider on every host importing this
      # module, not a per-model value. 39321 reserves 10% of the crucible
      # (nemochonk) 393216-token window, so compaction starts at 90%; the old
      # 26214 was 10% of the 262144-token window.
      reserveTokens = 39321;
    };
    subagents = {
      modelScope = {
        enforce = true;
        strict = true;
        agents.reviewer.allow = [ "inherit" ];
      };
    };
    # Model whitelist: every self-hosted provider this flake declares, plus the
    # scoped remote models above. Everything else pi can reach leaves the /model
    # list and the Ctrl+P cycle.
    #
    # The local half is derived, not copied: `builtins.attrNames piModels.providers`
    # is exactly the providers declared below (plus a host's `pi.extraProviders`),
    # so a new self-hosted endpoint joins the whitelist by being declared, and no
    # pattern ever matches nothing -- an unmatched pattern is a startup warning,
    # and `local-omlx/*` would be that warning on six of the seven hosts.
    #
    # This narrows, it does not enforce. `enabledModels` scopes startup selection
    # and cycling; the /model picker can still be toggled to show everything
    # (dist/modes/interactive/components/model-selector.js: `scope = "scoped" | "all"`).
    # Nothing checks a remote model id against either remote list -- not
    # piScopedRemoteModels, not piZdrRemoteModels, and not
    # ./extensions/sops-routing-guard.ts, which gates on the *provider* of the
    # running model and only ever refuses a switch out of a tainted session. So
    # both are scopes, not boundaries: toggling the picker reaches every retaining
    # endpoint, and an untainted session may use them. Recorded as such in the
    # design doc's goal section. The one place a remote id *is* checked against a
    # list is scripts/pi-secret-guard-tests.sh, and that bounds the compaction
    # summariser's candidates -- a build-time check, not a runtime gate.
    #
    # pi writes this key itself when a model is saved as default with Ctrl+S
    # (core/agent-session.js appends the reference to enabledModels). settings.json
    # is merged with the declared value winning, so every switch re-asserts the
    # whitelist -- the same contract `packages` below has for `pi install`.
    enabledModels =
      # The classifier provider is declared in `providers` so pi can reach it, and
      # excluded here so it never becomes a `typesafe/*` pattern: that pattern matches
      # no chat model, and an unmatched pattern is a startup warning. The name is
      # hardcoded on purpose -- one list, filtered, rather than a second list (design
      # doc decision 14).
      map (name: "${name}/*") (
        builtins.filter (n: n != "typesafe") (builtins.attrNames piModels.providers)
      )
      ++ piScopedRemoteModels
      # A host that needs one more remote model in the cycle adds it under
      # `pi.extraEnabledModels` in its userOptions.nix, as a considered exception
      # rather than by editing the whitelist here.
      ++ (piCfg.extraEnabledModels or [ ]);
    # Pinned to the versions this machine had installed. pi auto-installs these
    # into ~/.pi/agent/{npm,git} on startup; the array is replaced wholesale on
    # every switch, so a runtime `pi install` does not survive a rebuild -- add
    # it here instead.
    #
    # pi-web-access >= 0.36.0 and pi-subagents >= 0.76.0 are the first releases
    # that declare `typebox` under peerDependencies instead of dependencies.
    # The older pins (0.31.0 / 0.71.0) install a physical copy of typebox, which
    # pi rejects with an extension warning at every startup: a bundled copy can
    # bypass pi's extension module mapping and duplicate its runtime classes.
    # Do not downgrade past these.
    packages = [
      "npm:pi-web-access@0.36.0"
      "npm:pi-subagents@0.76.0"
      # Installed on the coder workspace with `pi install` and in use there; it
      # has to be declared because the wholesale array replacement above would
      # otherwise drop it on the next switch.
      "npm:@penumbral-labs/pi-copy-code@0.4.0"
      # superpowers v6.4.1
      "git:github.com/obra/superpowers@5bf4e78011075bcfc0dc295f0724994cd123ee71"
      # Two review extensions that share a name and do different jobs (issue
      # #192). pi-review adds `/review`: it forks the current conversation onto
      # a branch and reviews that fork once, as a maintainer, with the user and
      # assistant text of the branch as context; `/review-back` returns to the
      # reviewed branch with the findings in the editor. pi-review-loop adds
      # `/review-start` -- it keeps re-prompting the *same* agent until it
      # reports nothing left to fix -- plus `/review-plan`, `/review-max`,
      # `/review-status`, `/review-exit`, `/review-auto`, `/review-fresh`, the
      # `review_loop` tool, and the `/double-check` and `/double-check-plan`
      # prompt templates.
      #
      # Neither one interrupts anything unasked. pi-review-loop's `autoTrigger`
      # defaults to false, so "implement the plan" does not start a loop on its
      # own. That is a claim about the default, not about a keystroke being
      # required: `review_loop` is model-callable, so the agent can start the
      # loop or arm `autoTrigger` for the rest of a session. It cannot persist
      # that -- nothing in the package writes settings.json, and `session_start`
      # re-reads it and clears review mode -- so any arming dies with the session.
      #
      # pi-review is the only package here whose peer range excludes the pi these
      # hosts run: it declares `@earendil-works/pi-coding-agent: ^0.80.7` where
      # docs/packages.md asks for `"*"`. pi-subagents above is the array's other
      # non-star peer (`@earendil-works/pi-ai: >=0.86.1`) and the running pi
      # satisfies that one. The mismatch is cosmetic for a stronger reason than
      # it looks: pi installs managed npm packages with `npm install
      # --legacy-peer-deps` (dist/core/package-manager.js), so the peer range is
      # never solved at all rather than merely tolerated, and the import resolves
      # to the host's own pi. The typebox failure above is therefore unreachable
      # from this pin, not merely avoided. Both were loaded under pi 1.5.2 on
      # 2026-11-30 to check.
      #
      # Keep the two failure modes apart, because the quiet one is the install: an
      # extension that fails to LOAD exits the run, so a clean startup proves it
      # loaded, while a package that fails to INSTALL only warns and is skipped
      # (docs/packages.md). `pi list` shows the declaration, not the install;
      # `pi update --extensions` is what reconciles and reports a failed install.
      #
      # One cost that is not obvious from the word "review": `/review`'s own prompt
      # tells the model to delegate broad changes to subagents -- reconnaissance,
      # then scoped reviews, then validators, scaled to risk (pi-review
      # src/index.ts). Those children are requests against the same halogen slots
      # budgeted further down this file, so a `/review` over a wide diff spends more
      # of them than a single reviewer pass implies.
      #
      # Their knobs stay at upstream defaults on purpose -- pi-review's
      # thinkingLevel, read from ~/.pi/agent/pi-review.json and overridden per
      # checkout by `.pi/pi-review.json`, and pi-review-loop's `reviewerLoop` block
      # in settings.json. That file is merged rather than replaced, so a
      # hand-written `reviewerLoop` there survives every switch; declare it here
      # only if the machines should stop being allowed to differ.
      #
      # pi-review-loop also imports `@sinclair/typebox` as a value without
      # declaring it and resolves it through pi's own loader alias -- a pi that
      # drops that alias breaks this pin at load time.
      "npm:pi-review@1.2.1"
      "npm:pi-review-loop@0.4.4"
      # The outbound half of the same concern as ./extensions/sops-routing-guard.ts:
      # that one stops secrets reaching a *model*, this one stops them reaching
      # *git*. It intercepts `git commit` and `git push`, regex-scans the diff, and
      # then asks the session's own model to review what the regex missed -- no
      # extra API key, no extra provider, and nothing runs unless a commit or push
      # is attempted.
      #
      # Vendored under ./extensions/pi-secret-guard.ts rather than pinned from npm:
      # upstream 1.2.15's Generic Password Assignment rule hard-blocked encrypted
      # password values in SOPS-encrypted Kubernetes Secrets. The local copy is the
      # same extension with a narrow SOPS validation exemption.
    ];
  };

  # Machine-local providers a host declares under `pi.extraProviders` in its
  # userOptions.nix, merged into `piModels.providers` below (a same-named key
  # replaces the declared provider wholesale).
  #
  # Why the hook exists: models.json is a *read-only symlink* into the store (see
  # `_link_pi_json` below), so an endpoint that only exists on one box -- an omlx
  # server on 127.0.0.1 on the laptop -- has no other place to live. Before the
  # link it was a hand-edit of ~/.pi/agent/models.json, and the link change
  # silently dropped those edits (they survive only as models.json.pre-link).
  # Anything machine-local now has to be declared here to be seen by pi.
  piExtraProviders = piCfg.extraProviders or { };

  piModels = {
    providers = {
      llm01-halogen = {
        # Default is llm01's LAN address. The endpoint is an nginx reverse
        # proxy on llm01 (binds 0.0.0.0:8731, forwarding to crucible on
        # loopback :8790), so any host on the LAN (or VPN) reaches it here.
        # Override per machine via `pi.baseUrl` in that host's userOptions.nix.
        #
        # Two hosts override it, and they are the two coder workspace attributes:
        # `coder-workspace` (llm01 podman) points at `host.containers.internal`,
        # the podman gateway, which is cheaper than hairpinning out to the LAN
        # address from inside the container. The titan workspaces reach this same
        # address over the mesh, so they could take the default, but they name it
        # explicitly instead to keep the mesh route next to the thing that depends
        # on it; see home/hosts/coder-workspace-titan/userOptions.nix.
        #
        # No runtime autodetection on purpose. This file is merged over
        # ~/.pi/agent/models.json with the declared value winning, so whatever
        # baseUrl Nix chose at eval time is authoritative on every switch. A value
        # picked at activation time would either be overwritten on the next switch
        # or overwrite nothing, and both fail silently into a pi that cannot reach
        # its model.
        baseUrl = piCfg.baseUrl or "http://192.168.0.29:8731/v1";
        api = "openai-completions";
        # The LAN endpoint is unauthenticated; pi requires the field to be present.
        apiKey = "dummy";
        compat = {
          supportsDeveloperRole = false;
          supportsReasoningEffort = true;
        };
        models = [
          {
            id = "halogen-current";
            name = "halogen-current (llm01)";
            contextWindow = 393216;
            maxTokens = 65536;
            # The endpoint serves a reasoning model (crucible / nemochonk,
            # Mistral 5 Nano). pi only exposes thinking levels when `reasoning`
            # is set: getSupportedThinkingLevels() returns ["off"] for a model
            # without it, so /thinking showed nothing else.
            # `compat.supportsReasoningEffort` only controls whether a
            # reasoning_effort is sent at all -- it does not make the levels
            # selectable.
            reasoning = true;
            # crucible's OpenAI-compatible API accepts reasoning_effort values
            # {none, minimal, low, medium, high, xhigh, max} (upstream
            # docs/SERVER.md "Supported request options"), and "without an
            # explicit enable_thinking, a level turns thinking on and `none`
            # turns it off" -- the same value set halogen served, so pi's level
            # names pass through unchanged. The map still pins the levels that
            # need it:
            #   * `off -> "none"` -- crucible's value for no reasoning; without
            #     it pi sends no reasoning_effort when off and the server
            #     default (--default-thinking) would still think.
            #   * `xhigh`/`max` -- pi lists these only when the map defines
            #     them; crucible accepts both and maps high/max to xhigh.
            # The engine-internal wire mapping (NEMOCHONK_DESIGN.md
            # "off/none/minimal -> low") is a different layer from this HTTP
            # request field; confirm against the live engine post-deploy that
            # reasoning_effort "none" suppresses thinking.
            thinkingLevelMap = {
              off = "none";
              xhigh = "xhigh";
              max = "max";
            };
            # crucible's nemochonk (Mistral 5 Nano) is multimodal with the
            # vision tower enabled by default -- upstream only disables it via
            # --no-vision -- so /v1 accepts image content parts. Without this
            # pi treats the model as text-only and never attaches images.
            input = [
              "text"
              "image"
            ];
          }
        ];
      };
    }
    # Opt-in second route to the same endpoint, for a machine that is neither on llm01's LAN nor on
    # the WireGuard mesh -- the two MacBooks. Declared by setting `pi.publicApiKey` in that host's
    # userOptions.nix; a host that does not set it gets no public provider at all, which is right for
    # the coder workspaces and llm01 itself, where the LAN or mesh route is always available and a
    # second one is just another way to leave the network.
    #
    # There is no automatic failover anywhere here: pi does not try a second provider when one is
    # unreachable, so the away-and-still-on-the-LAN-provider symptom is a request that hangs until it
    # times out, not a clean error. The user picks it with /model, deliberately.
    #
    # The key is never in this repo and never in Nix: the repo is public and the store is
    # world-readable and keeps every copy forever. A host passes pi's `!command` form, which reads it
    # from the macOS login keychain at request time and is not cached. Provisioning is one manual
    # step outside git, which is the point -- a Nix activation cannot create it:
    #   security add-generic-password -a javier -s llm-titan -U -w
    #
    # Derived from the provider above rather than copied. `id` is what pi sends as the request's model
    # name, so the two routes cannot declare different ids, and compat, thinkingLevelMap and the vision
    # `input` all have to match the LAN route exactly -- a copy would be a second thing to keep in
    # sync, and the two MacBooks are already two hosts to keep in sync. The self-reference is safe
    # because `//` forces only the keys of its right-hand attrset: `llm01-halogen`'s value is reached
    # without forcing this branch's value, so nothing here is circular.
    #
    # `/v1` is load-bearing. pi appends /chat/completions to baseUrl, so a bare host asks halogen for
    # /chat/completions and gets `404 not_found_error` from uvicorn -- an auth-shaped symptom from a
    # path-shaped mistake, because the forwardAuth answers `401` first and a `404` therefore means the
    # credential was already accepted and the route is wrong.
    // lib.optionalAttrs (piCfg.publicApiKey or "" != "") {
      llm01-halogen-public = piModels.providers.llm01-halogen // {
        baseUrl = "https://llm.titan.arrieta.eu/v1";
        apiKey = piCfg.publicApiKey;
        # Only the display name differs. pi's /model list shows `name`, so two identical names for
        # two routes would be a guessing game; `id` stays identical because it is what goes on the
        # wire.
        models = map (
          m:
          m
          // {
            name = m.name + " (via titan)";
          }
        ) piModels.providers.llm01-halogen.models;
      };
    }
    # The classifier endpoint, emitted only when the host supplies a key.
    #
    # Same idiom as `pi.publicApiKey` above, and for the same reason: a host that did
    # not opt in gets no override at all, so `models.json` stays byte-identical to the
    # pre-classifier file. Declaring it with an empty key would put a credential-less
    # classifier in the catalog, which fails differently from "adjudication disabled".
    #
    # `typesafe` is a pi BUILT-IN provider, so overriding it in place keeps the catalog
    # entry (`jev-latest`) and the `typesafe-system-one` implementation; only baseUrl
    # and the key change. Probe P2 confirmed that against the live endpoint.
    //
      lib.optionalAttrs
        ((piCfg.classifier.apiKey or "") != "" && builtins.isString (piCfg.classifier.apiKey or ""))
        {
          typesafe = {
            # No Nix-side default exists for a freeform `pi.*` attrset, so the default
            # lives here rather than in an option.
            baseUrl = piCfg.classifier.baseUrl or "https://jev.titan.arrieta.eu/v1";
          }
          # The key is merged in, not assigned inline: this repo's secret scanner blocks
          # a literal `apiKey =` line, and the value is a "!command" pi resolves once per
          # process, never a literal.
          // {
            inherit (piCfg.classifier) apiKey;
          };
        }
    # Deliberately AFTER the block above: a host's `pi.extraProviders.typesafe` wins,
    # which is an unsupported half-configuration. The detector's enable signal is the
    # PRESENCE of `providers.typesafe` in models.json -- it cannot see the key at load --
    # so a keyless entry here registers the detector and every hit then takes the
    # fail-open "unavailable" path (one notice per session) instead of disabling it.
    # The merge below is also shallow: a host overriding only `baseUrl` through
    # `pi.extraProviders.typesafe` drops the `apiKey` emitted above.
    // piExtraProviders;
  };

  piSettingsFile = jsonFormat.generate "pi-settings.json" piSettings;
  piModelsFile = jsonFormat.generate "pi-models.json" piModels;

  # pi-subagents concurrency, bounded for the shared endpoint.
  #
  # llm01's halogen has 8 KV slots on the active qwen4-35b-a3b-ht4 profile and
  # is used by other clients too, so keep pi's per-session load small. N=2
  # concurrent top-level async runs and C=2 children per run put one parent
  # session at 1 parent + 2 x 2 = 5 requests, leaving 3 slots for other callers
  # on the pool. This replaces the N=1/C=3 cap that was sized against the
  # 4-slot qwen38-flash-next profile (HALOGEN_KV_SLOTS=4).
  #
  # These are per-session/per-run bounds, not an endpoint quota:
  # - Two active pi sessions each get their own N=2 budget, so two sessions can
  #   reach 10 requests (> 8 slots). Avoid running async workflows from two
  #   sessions at once; this config cannot coordinate across processes.
  # - Foreground workflows/parallel calls do not consume
  #   `maxActiveAsyncRunsPerSession` and get their own per-run C=2 limit. With
  #   two async runs active, a foreground workflow can add 2 children (6
  #   requests; the parent is blocked while it waits).
  #
  # Docs for the two knobs (pi-subagents 0.76.0, docs/configuration.md):
  # - `maxActiveAsyncRunsPerSession`: top-level async runs per parent session.
  #   Unset/0 is unlimited; a positive value reserves a slot before any run
  #   artifact exists.
  # - `globalConcurrencyLimit`: children running at once inside one run; default
  #   20. Exceeding slots queues; it does not fail.
  # `capacity.abandonedSlotReleaseAfterMs` is left at its 20-minute default: at
  # N=2 a wedged run only holds one of the two slots.
  #
  # A host that serves a different endpoint overrides any of these keys under
  # `pi.subagentConcurrency` in its userOptions.nix; recursiveUpdate keeps the
  # sibling values. Keep override values in range: pi-subagents validates the
  # whole config on load, and these keys are not in FAIL_CLOSED_CONFIG_KEYS, so
  # one invalid value (e.g. capacity.abandonedSlotReleaseAfterMs outside
  # 5min..24h or maxActiveAsyncRunsPerSession < 0) makes loadConfig return {}
  # and silently drops every cap here, leaving async concurrency unlimited.
  # Accepted ranges: maxActiveAsyncRunsPerSession >= 0 (0 = unlimited);
  # capacity.abandonedSlotReleaseAfterMs = false or 5..1440 minutes.
  piSubagentConfig = lib.recursiveUpdate {
    # C -- children running at once inside one run.
    globalConcurrencyLimit = 2;
    # N -- top-level async runs at once across the session.
    maxActiveAsyncRunsPerSession = 2;
  } (piCfg.subagentConcurrency or { });

  # Only rendered when pi-subagents is actually pinned above: the file means
  # nothing without the extension, and a config for a package nobody installed
  # is one more thing that reads as live.
  piSubagentsPackage = lib.findFirst (
    p: lib.hasPrefix "npm:pi-subagents@" p
  ) null piSettings.packages;

  # Linked into the store, not merged -- see the note on `piSettings` for the
  # rule. pi-subagents only reads this file: 0.76.0 ships saveConfig/updateConfig
  # in extensions/subagent/config.js and nothing in the package calls them, so
  # there is no writer to keep writable. The trade is the same one models.json
  # makes: if a future version starts persisting settings there, it fails with
  # EACCES at the moment of the write rather than quietly diverging until the
  # next switch overwrites it.
  piSubagentConfigFiles = lib.optionalAttrs (piSubagentsPackage != null) {
    ".pi/agent/extensions/subagent/config.json" = {
      source = jsonFormat.generate "pi-subagent-config.json" piSubagentConfig;
      # A hand-made config is exactly what this collides with. force because Home
      # Manager refuses to replace one that is not its own symlink, and a refused
      # link would fail the whole home generation over one file.
      force = true;
    };
  };

  # Skills vendored from their upstream repos into pi's personal skills dir.
  # These used to be installed imperatively with the `skills` CLI, which left
  # ~/.agents/skills plus a .skill-lock.json nothing in this repo could
  # reproduce. The name list is explicit rather than a directory glob so a skill
  # added upstream cannot silently join the agent's routing table on a flake
  # update.
  #
  # pi scans ~/.agents/skills as well as ~/.pi/agent/skills (Agent Skills
  # layout), and a name collision keeps the first hit and warns on every start.
  # The ~/.agents/skills copies were byte-identical to these except for
  # cocoindex, where they were an older upstream revision, so they were dead
  # weight that only produced 28 startup warnings; they were removed on
  # 2026-10-05 and must stay removed -- the activation pruner below deletes any
  # copy of these names that reappears there and reports the ones it does not
  # recognise. Re-run `ls ~/.agents/skills` if the warnings come back -- an old
  # `skills` CLI install on another host recreates them there.
  #
  # One layout rule for every entry: <input>/skills/<name>. For the flake inputs
  # `input` is the upstream repo root; for cocoindex it is a repo-root mirror
  # committed under vendor/, so the same rule applies and no per-entry override
  # is needed. Two escape hatches: `root = true` for upstreams that put SKILL.md
  # at the repo root instead of under skills/<name>/, and `dir = name: path` for
  # an upstream whose skill folder is not self-contained -- used by EGM, which
  # reads sibling trees at run time (see `skillDir` in ./egm.nix).
  # The Elephant-Goldfish Model mapping lives in ./egm.nix -- the vendored
  # upstream tree is not usable by pi as-is, and the reason why is documented there
  # rather than here, where the rest of pi's config is. This module owns the wiring:
  # `skillNames` joins piSkillNames so the pruner keeps them, `skillDir` is the
  # `dir` override on the EGM entry below, `agentFiles` goes into home.file, and
  # `personas` names the activation report's declared set.
  piEgm = import ./egm.nix {
    inherit pkgs lib;
    root = agentSkills.egm;
  };

  piVendoredSkills = [
    {
      input = agentSkills.caveman;
      origin = "JuliusBrussee/caveman";
      names = [
        "cavecrew"
        "caveman"
        "caveman-commit"
        "caveman-compress"
        "caveman-discover"
        "caveman-evidence-review"
        "caveman-explore"
        "caveman-help"
        "caveman-learn"
        "caveman-manage"
        "caveman-optimize"
        "caveman-review"
        "caveman-setup"
        "caveman-stats"
        "investigate-first"
        "lean-build"
        "migration"
        "safe-refactor"
        "surgical-patch"
        "verify-and-stop"
      ];
    }
    {
      input = agentSkills.gitguardian;
      origin = "gitguardian/agent-skills";
      names = [
        "check-hmsl"
        "create-honeytokens"
        "install-hooks"
        "scan-machine"
        "scan-secrets"
        "triage-incidents"
      ];
    }
    {
      input = agentSkills.vercel;
      origin = "vercel-labs/skills";
      names = [ "find-skills" ];
    }
    {
      # Rewrites dense English into ASD-STE100 Simplified Technical English for
      # text a machine must parse without a human (tool descriptions, error
      # messages, inter-agent instructions). Ships a python linter alongside.
      input = agentSkills.asd-ste100;
      origin = "danyuchn/asd-ste100-skill";
      # Single-skill repo: SKILL.md, references/, scripts/ sit at the root.
      root = true;
      names = [ "asd-ste100" ];
    }
    {
      # Fish-shell-scripting guidance from porada/domfiles. The upstream repo is a
      # multi-skill monorepo (skills/<name>/ for all twelve), so the shared layout
      # rule applies and no per-entry override is needed. Its default branch is
      # `master`, so the flake input carries no ref.
      #
      # This one matters for hand-over commands: AGENTS.md records that every
      # command handed to the operator is pasted into fish, and bashisms fail in
      # ways that look like the task failing rather than the shell. The skill
      # makes that failure mode a routed concern instead of a remembered rule.
      input = agentSkills.domfiles;
      origin = "porada/domfiles";
      names = [ "fish-shell-scripting" ];
    }
    {
      # Vendored in-repo rather than as a flake input: cocoindex-io/cocoindex is a
      # ~114MB framework repo, and a `flake = false` input would fetch all of it
      # on every `nix flake update` to reach one skill folder. vendor/cocoindex/
      # mirrors that repo's root so the shared <input>/skills/<name> rule holds.
      input = ../../../vendor/cocoindex;
      origin = "cocoindex-io/cocoindex";
      names = [ "cocoindex" ];
    }
    {
      # EGM -- see ./egm.nix. `dir` replaces the usual
      # `<input>/skills/<name>` link because these skills cannot work from a bare
      # skill folder: they read the repo-root `agents/` and `resources/` trees at
      # run time.
      input = agentSkills.egm;
      origin = "google/elephant-goldfish-model";
      dir = piEgm.skillDir;
      names = piEgm.skillNames;
    }
  ];

  # Every name pi owns. Used both to build home.file and by the activation
  # pruner below, which treats anything outside this list as drift.
  piSkillNames = lib.flatten (map (s: s.names) piVendoredSkills);

  # Skills that must be visible to more than pi, as symlinks in
  # ~/.agents/skills -- the cross-agent Agent Skills location pi scans as a user
  # skill root, and the one Codex reads as well.
  #
  # superpowers is deliberately *not* in piVendoredSkills: it ships as a pi
  # package, pinned in `piSettings.packages` above, and pi's package manager
  # checks it out under ~/.pi/agent/git/github.com/obra/superpowers. Pointing
  # ~/.agents/skills/superpowers at that checkout instead of keeping a second
  # clone is what makes it quiet. pi loads skills by canonical path and silently
  # skips a file it has already loaded through another path, so one file behind
  # two scan roots costs nothing; two *different* files with the same skill name
  # produce a collision warning per skill per start, and the copy pi happens to
  # scan first wins the routing table. That is what sat here until 2026-10-24: a
  # `skills`-CLI-era clone at ~/.codex/superpowers, symlinked into ~/.agents, at
  # v6.2.0, beating the v6.4.1 pin declared above. Every pin bump since August
  # was decorative and nothing on the machine said so.
  #
  # The target is derived from the pin rather than written out again: a pin that
  # moves to a mirror or another owner has to move the link with it, or the link
  # quietly keeps serving the old checkout and nothing between two switches
  # notices. pi keys its git checkouts by host/owner/repo, not by rev, so a rev
  # bump moves the contents and leaves the path alone.
  #
  # The target is a runtime directory pi creates on startup, not a store path, so
  # this cannot be a `home.file` entry -- that would copy the tree into the store
  # and freeze it against the pin. The activation step below makes the link.
  piSuperpowersPackage = lib.findFirst (
    p: lib.hasPrefix "git:github.com/obra/superpowers@" p
  ) null piSettings.packages;

  piSharedAgentSkillLinks = lib.optionals (piSuperpowersPackage != null) [
    {
      name = "superpowers";
      target =
        let
          # "git:github.com/obra/superpowers@<rev>" -> "github.com/obra/superpowers"
          repo = builtins.head (lib.splitString "@" (lib.removePrefix "git:" piSuperpowersPackage));
        in
        "${config.home.homeDirectory}/.pi/agent/git/${repo}/skills";
    }
  ];
  piSharedAgentSkillNames = map (l: l.name) piSharedAgentSkillLinks;

  # Links into *other* agents' own skill dirs, by absolute path.
  #
  # Different from the shared links above in one way that matters: pi's module
  # does not get to create another agent's home. `require-parent` below skips
  # these silently when the agent's directory is absent, so a host without Codex
  # does not grow a ~/.codex because of a pi change. Nothing here prunes those
  # dirs -- Codex's own skill-installer writes there, and this repo cannot tell
  # its installs from drift.
  #
  # find-skills is here because it had been hand-made drift: the link pointed at
  # ~/.agents/skills/find-skills, which the 2026-10-05 legacy cleanup deleted, so
  # Codex had been silently missing the skill for weeks and no file in this repo
  # said anything about it. The target is now the store-backed vendored copy pi
  # uses -- same content, and it survives a switch.
  piForeignAgentSkillLinks = [
    {
      # Codex's personal skill dir. It also holds ~/.codex/skills/.system, which
      # is Codex's own and is never touched from here.
      path = "${config.home.homeDirectory}/.codex/skills/find-skills";
      target = "${config.home.homeDirectory}/.pi/agent/skills/find-skills";
    }
  ];

  # Shell for the activation entry below: one `_pi_skill_link` call per declared
  # link. Bound here rather than inlined because the activation string is an
  # indented literal and nested indentation inside it reads badly.
  piSkillLinkCommands =
    lib.concatMapStrings
      (l: ''
        _pi_skill_link "${l.path}" "${l.target}"${l.extra or ""}
      '')
      (
        map (l: {
          path = "${config.home.homeDirectory}/.agents/skills/${l.name}";
          inherit (l) target;
        }) piSharedAgentSkillLinks
        ++ map (l: {
          inherit (l) path target;
          extra = " require-parent";
        }) piForeignAgentSkillLinks
      );

  piSkillFiles = builtins.listToAttrs (
    lib.flatten (
      map (
        s:
        map (
          n:
          lib.nameValuePair ".pi/agent/skills/${n}" {
            source =
              if s ? dir then
                s.dir n
              else if s.root or false then
                "${s.input}"
              else
                "${s.input}/skills/${n}";
            # force: these paths already exist as unmanaged symlinks left by the
            # `skills` CLI, which Home Manager would otherwise refuse to replace.
            force = true;
          }
        ) s.names
      ) piVendoredSkills
    )
  );
  # pi extensions this repo owns, linked read-only into ~/.pi/agent/extensions.
  # Unlike settings.json these are never written by pi, so a link is honest: the
  # edit fails where it is attempted instead of disappearing on the next switch.
  # A hand-written extension has to be listed here (and vendored under
  # ./extensions/) to survive a switch; the activation step below names any it
  # does not declare.
  # Named for where summaries go, not for the model that produces them: the model
  # ids live in the extension's SUMMARIZERS list, and a file named after one of
  # them goes stale the first time the catalog changes. It already has once.
  #
  # sops-routing-guard.ts gates read/bash/grep on the *provider* of the running model,
  # so secrets read under a self-hosted endpoint cannot ride into a remote
  # provider's context on a /model switch. It learns which providers are local by
  # reading models.json -- the same generated file pi reads -- so there is exactly
  # one list of providers in the system, not two that a switch must keep in step.
  piExtensionNames = [
    "compaction-summarizer.ts"
    # The outbound commit/push guard, vendored from pi-secret-guard@1.2.15 with a
    # SOPS-aware exemption; see its header for the validation rules.
    "pi-secret-guard.ts"
    # The detector. It registers nothing unless models.json carries
    # `providers.typesafe`, so loading it on every host is inert (design doc §6.1).
    "secret-routing.ts"
    "sops-routing-guard.ts"
  ];

  # Helper modules installed beside the extensions but NOT linked into
  # ~/.pi/agent/extensions (pi would try to load them as extension entry points).
  # They live in the same store directory so sibling imports resolve after pi's
  # realpath canonicalization; see piExtensionStoreDir below.
  piExtensionHelperNames = [ "pi-secret-guard-scanner.ts" ];

  # Extensions this repo declared and no longer does, named so the activation can
  # delete them. The startup pruner only *reports* undeclared extensions -- right
  # for a hand-written file this repo does not own, wrong for one it wrote and
  # renamed, because home-manager does not remove a home.file entry that stopped
  # being declared and pi keeps loading whatever is on disk.
  #
  # compaction-openrouter.ts is that case, and it is not cosmetic. Pi keeps the
  # LAST session_before_compact handler result (ExtensionRunner.emit overwrites
  # `result` for each handler that returns one), and the old file has no taint
  # gate: it answers every compaction with a remote OpenRouter summary and
  # silently overrides the taint-aware summarizer, in whichever order the two
  # load. The content is in git, so deleting it loses nothing.
  piRetiredExtensionNames = [ "compaction-openrouter.ts" ];

  # Both extension files are installed from ONE store path, not one per file.
  #
  # Why: compaction-summarizer.ts imports `taintFromTranscript` from
  # ./sops-routing-guard.ts, and pi canonicalizes an extension path with
  # realpathSync before loading it (canonicalizePath in dist/utils/paths.js,
  # called by core/extensions/loader.js). `source = ./extensions/${n}` gives each
  # file its own store path, so the summarizer's realpath sits alone in
  # /nix/store/<hash>-compaction-summarizer.ts and the sibling import resolves to
  # a file that is not there. pi does not fail a switch over that -- it reports a
  # failed extension and loads the rest -- so the symptom is a silently missing
  # taint gate, the worst failure this pair can have.
  #
  # cp, not a symlink: the files have to be real files in $out. A link back to the
  # single-file store path would be realpath'd straight back to that directory and
  # undo the whole point.
  piExtensionStoreDir = pkgs.runCommand "pi-extensions" { } (
    ''
      mkdir -p "$out"
    ''
    + lib.concatMapStringsSep "\n" (
      n:
      let
        p = ./extensions/${n};
      in
      ''cp ${p} "$out/${n}"''
    ) (piExtensionNames ++ piExtensionHelperNames)
  );

  # Extensions another tool owns: it installs them and it updates them in place,
  # so this repo names them without linking them. Deliberately *not* added to
  # piExtensionNames -- a read-only store symlink would stop the owning tool's
  # updater from rewriting the file, which is the opposite of what it expects.
  #
  # herdr-agent-state.ts is written by herdr (installed through `herdrPkg`) and
  # says so in its own header: "managed by herdr; reinstalling or updating the
  # integration overwrites this file", above a HERDR_INTEGRATION_VERSION line the
  # updater matches on. It is live -- HERDR_ENV=1 inside a herdr pane, reporting
  # agent state to the pane it runs in -- so deleting it is not an option, and
  # vendoring it would freeze it against the next herdr update.
  piForeignExtensionNames = [ "herdr-agent-state.ts" ];

  # Directories under ~/.pi/agent/extensions that this repo owns but does not
  # vendor as an extension. pi-subagents keeps its config at
  # extensions/subagent/config.json (linked by `piSubagentConfigFiles` above), and
  # the startup pruner below walks every entry in that directory. Naming it there
  # is safe because pi does not load a subdirectory as an extension unless it
  # holds an index.ts/index.js -- a `subagent` directory holding one JSON file is
  # inert to the loader -- so this buys a truthful sibling entry rather than an
  # exemption for something pi might execute.
  #
  # `subagent` is the only extra directory: sops-routing-guard.ts no longer ships a
  # config file of its own -- it reads the provider set from models.json, which the
  # activation already installs (see the guard extension's header).
  piExtensionDirNames = lib.optionals (piSubagentsPackage != null) [ "subagent" ];

  piExtensionFiles = builtins.listToAttrs (
    map (
      n:
      lib.nameValuePair ".pi/agent/extensions/${n}" {
        # From piExtensionStoreDir, not ./extensions/${n} -- one store path per
        # file breaks the sibling import; see the note there.
        source = "${piExtensionStoreDir}/${n}";
        # The live ~/.pi/agent/extensions entries were hand-written regular files
        # before this was declared; Home Manager refuses to replace anything that
        # is not its own symlink without this.
        force = true;
      }
    ) piExtensionNames
  );
  # The declared copy of the global agent instructions. pi seeds its local copy
  # via activation (seed-once, editable); Vibe reads that same local copy through
  # a symlink at ~/.vibe/AGENTS.md created in the activation script below.
  piAgentsMdFile = ./AGENTS.md;

in
{
  # pi comes from the `piPkg` special arg (nixos-unstable's `pi-coding-agent`;
  # see the `pi` note in flake.nix) because nixos-26.05 freezes pi-coding-agent
  # at an old release. It
  # stays gated with the rest of this module: on configOnly
  # hosts (the coder workspaces) pi is installed by hand, because its
  # closure pulls dns-root-data -- a root-owned, DB-unregistered leftover
  # of the workspace image's /nix/store that Nix cannot replace as uid
  # 1000. The agent *config* and the vendored skills below stay ungated
  # for exactly that reason, and follow `piEnable` instead.
  home.packages = lib.optionals (!configOnly) (lib.optionals piEnable [ piPkg ]);

  # Vendored skills -- see `piVendoredSkills` above. They route to pi, so
  # they go when pi does; Home Manager unlinks the ones it managed.
  home.file = lib.mkIf piEnable (
    piSkillFiles // piExtensionFiles // piEgm.agentFiles // piSubagentConfigFiles
  );

  home.activation = lib.mkIf piEnable {
    piAgentConfig =
      lib.hm.dag.entryAfter [ "writeBoundary" ] # bash
        ''
          _pi_agent_dir="${config.home.homeDirectory}/.pi/agent"
          _pi_jq="${lib.getExe pkgs.jq}"
          mkdir -p "$_pi_agent_dir"

          # settings.json -- merged, because pi writes this file itself. Loud by
          # construction: whenever the merge changes the file it names the keys it
          # overwrote and the local-only keys it preserved, and keeps the copy it
          # replaced at settings.json.pre-hm.
          _merge_pi_json() {
            _declared="$1"
            _target="$2"
            # A leftover home.file symlink would make the merge write into the store.
            if [ -L "$_target" ]; then
              rm -f "$_target"
            fi
            _tmp="$(mktemp "$_target.XXXXXX")"
            # -S on every write, not just on read: the change test below compares
            # bytes, so if the merged output were only as canonical as jq happened
            # to print it, a reflowed declared file would read as a change on
            # every single switch and the log would become noise. Canonicalising
            # on the way in makes the comparison about content, and a legacy
            # non-canonical file self-heals on the first switch instead of
            # reporting itself as changed forever after.
            if [ -f "$_target" ]; then
              # Replace a declared model scope as a unit so a legacy global
              # allow list cannot survive when a reviewer-only scope exists.
              if ! $_pi_jq -s -S '.[0] as $existing | .[1] as $declared | ($existing * $declared) | if $declared.subagents?.modelScope == null then . else .subagents.modelScope = $declared.subagents.modelScope end' "$_target" "$_declared" > "$_tmp"; then
                rm -f "$_tmp"
                # A declared scope must never silently leave an old scope active.
                # Only an explicitly absent scope retains best-effort behavior.
                if $_pi_jq -e '.subagents.modelScope == null' "$_declared" >/dev/null 2>&1; then
                  echo "piAgentConfig: failed to merge $_target, leaving it untouched" >&2
                  return 0
                fi
                echo "piAgentConfig: failed to merge $_target with a declared subagents.modelScope; aborting activation" >&2
                return 1
              fi
            else
              if ! $_pi_jq -S . "$_declared" > "$_tmp"; then
                rm -f "$_tmp"
                # A declared scope must be installed; only an explicitly absent
                # scope keeps the best-effort behavior.
                if $_pi_jq -e '.subagents.modelScope == null' "$_declared" >/dev/null 2>&1; then
                  echo "piAgentConfig: cannot read the declared $_declared, leaving it untouched" >&2
                  return 0
                fi
                echo "piAgentConfig: cannot install the declared $_declared with a declared subagents.modelScope; aborting activation" >&2
                return 1
              fi
            fi
            chmod 0644 "$_tmp"
            if cmp -s "$_tmp" "$_target" 2>/dev/null; then
              rm -f "$_tmp"
              return 0
            fi
            if [ -f "$_target" ]; then
              # `keys[] as $k` rather than `keys[] | select(... . ...)`: after the
              # pipe the dot is the key, so `$b | has(.)` silently reads as
              # `has($b)` and the filter passes everything. Binding $k keeps both
              # sides of the comparison explicit -- and the trailing `| $k` is not
              # decoration: `select` passes its *input* through, not the variable
              # it was given, so without it the array collects whole objects and
              # join() fails. No 2>/dev/null here either: a report that cannot be
              # computed should say so on stderr, not quietly print "none", which
              # is the silence this whole change exists to remove. The `|| _x=""`
              # only keeps set -e from aborting the switch over a cosmetic line.
              _over="$($_pi_jq -s -r '. as [$a, $b] | [ $b | keys[] as $k | select(($a | has($k)) and ($a[$k] != $b[$k])) | $k ] | join(" ")' "$_target" "$_declared")" || _over=""
              _kept="$($_pi_jq -s -r '. as [$a, $b] | [ $a | keys[] as $k | select(($b | has($k)) | not) | $k ] | join(" ")' "$_target" "$_declared")" || _kept=""
              if [ -z "$_over" ]; then _over=none; fi
              if [ -z "$_kept" ]; then _kept=none; fi
              cp -p "$_target" "$_target.pre-hm"
              echo "piAgentConfig: $_target updated -- declared over: $_over; local-only kept: $_kept; previous copy at $_target.pre-hm" >&2
            else
              echo "piAgentConfig: $_target created from the declared copy" >&2
            fi
            mv "$_tmp" "$_target"
          }

          # models.json -- linked, not merged. pi only reads this one, so merging
          # bought nothing and left a writable file that every switch overwrote
          # without a word. A symlink into the store is read-only: an edit now
          # fails where it is made, not silently on the next activation.
          #
          # The one thing this trades away, stated plainly: if pi ever starts
          # writing models.json -- a /model save, or the Radius gateway metadata
          # cache providers.md mentions -- it fails with EACCES instead of
          # quietly winning. Neither path is reachable from the providers declared
          # here, and a hard failure is the better default for a file this repo
          # already owns outright.
          _link_pi_json() {
            _declared="$1"
            _target="$2"
            if [ -L "$_target" ]; then
              if [ "$(readlink "$_target")" = "$_declared" ]; then
                return 0
              fi
              echo "piAgentConfig: relinking read-only $_target -> $_declared" >&2
              rm -f "$_target"
            elif [ -e "$_target" ]; then
              # Migration from the merged-regular-file layout. Worth a backup only
              # if there is local content in it to lose; byte comparison, so a
              # merely reflowed file still gets one rather than vanishing.
              if ! cmp -s "$_target" "$_declared"; then
                cp -p "$_target" "$_target.pre-link"
                echo "piAgentConfig: $_target held content the flake does not declare; kept at $_target.pre-link" >&2
              fi
              echo "piAgentConfig: $_target is now a read-only link to the declared copy -- change the flake, not this file" >&2
              rm -f "$_target"
            fi
            ln -s "$_declared" "$_target"
          }

          _merge_pi_json "${piSettingsFile}" "$_pi_agent_dir/settings.json"
          _link_pi_json "${piModelsFile}" "$_pi_agent_dir/models.json"

          # AGENTS.md -- the global agent instructions. Seeded, never overwritten.
          #
          # This is the one declared file that the human and the agent both edit:
          # every "written 2026-XX-XX after this bit me" entry in it started life
          # as a lesson recorded mid-session, in a session that had no thought for
          # git. So the two honest options were a read-only link (models.json's
          # treatment) or a silent overwrite, and both lose the lesson: a link
          # makes the append fail with EACCES and the agent moves on, and an
          # overwrite deletes it on the next switch without a word.
          #
          # The rule here is seed-once plus a loud divergence report. A new
          # machine gets the declared copy on its first switch -- that is the
          # sharing this file exists for -- and a machine with local edits keeps
          # them and is told, on every switch, exactly how far it has drifted and
          # which two commands end the disagreement. Same contract as the
          # settings.json merge above and the extensions report below: nothing is
          # rewritten without saying so.
          #
          # Guarded on DRY_RUN because this block writes; see the note in
          # base.nix's cleanup entry about the 2026-10-12 dry-run incident.
          _pi_agents_declared="${piAgentsMdFile}"
          _pi_agents_local="$_pi_agent_dir/AGENTS.md"
          if [ ! -e "$_pi_agents_local" ]; then
            if [ -z "''${DRY_RUN:-}" ]; then
              cp "$_pi_agents_declared" "$_pi_agents_local"
              chmod 0644 "$_pi_agents_local"
              echo "piAgentConfig: seeded $_pi_agents_local from the declared copy" >&2
            fi
          elif ! cmp -s "$_pi_agents_local" "$_pi_agents_declared"; then
            _pi_agents_drift="$(diff "$_pi_agents_declared" "$_pi_agents_local" | grep -c '^[<>]' || true)"
            echo "piAgentConfig: $_pi_agents_local differs from the declared copy by ''${_pi_agents_drift} line(s); local file kept. Land the lesson with cp $_pi_agents_local modules/home-manager/pi/AGENTS.md, or accept the flake with cp $_pi_agents_declared $_pi_agents_local" >&2
          fi

          # Vibe reads ~/.vibe/AGENTS.md as its global instructions. Symlink it to
          # the pi local copy so both agents share the same file -- including any
          # local edits that have drifted from the declared source. Created here
          # (not home.file) because the target is a runtime path, not a store path,
          # and because it must be ordered after the seeding above.
          _vibe_agents="${config.home.homeDirectory}/.vibe/AGENTS.md"
          if [ -z "''${DRY_RUN:-}" ]; then
            mkdir -p "$(dirname "$_vibe_agents")"
            ln -sfn "$_pi_agents_local" "$_vibe_agents"
          fi

          # Unmanaged skills must not be present. A SKILL.md backed by no flake
          # input joins the model's routing table silently, and cannot be
          # reproduced or reviewed from this repo -- that is how 21 supipowers
          # copies and 2 frontmatter-less ones ended up in ~/.pi/agent/skills,
          # the latter failing every start with "description is required".
          # Prune the dir down to the declared set; a hand-written skill has to
          # go into piVendoredSkills to survive a switch.
          #
          # Runs in a subshell with cd so the glob yields bare names: a Nix
          # indented string interpolates dollar-brace, so the usual bash
          # parameter expansion to strip a directory prefix is not available.
          _pi_skill_names=" ${lib.concatStringsSep " " piSkillNames} "
          if [ -d "$_pi_agent_dir/skills" ]; then
            (
              cd "$_pi_agent_dir/skills" || exit 0
              for _n in *; do
                [ -e "$_n" ] || continue
                case "$_pi_skill_names" in *" $_n "*) continue ;; esac
                echo "piAgentConfig: removing unmanaged skill $_pi_agent_dir/skills/$_n" >&2
                rm -rf "$_n"
              done
            )
          fi

          # Retired extensions this repo wrote, deleted before the report below
          # runs -- otherwise the same switch prints "undeclared pi extension" for
          # a file it is about to remove. Reporting is not enough for these: see
          # piRetiredExtensionNames. Guarded on DRY_RUN because it writes.
          for _n in ${lib.concatStringsSep " " piRetiredExtensionNames}; do
            if [ -e "$_pi_agent_dir/extensions/$_n" ] || [ -L "$_pi_agent_dir/extensions/$_n" ]; then
              if [ -z "''${DRY_RUN:-}" ]; then
                rm -f "$_pi_agent_dir/extensions/$_n"
                echo "piAgentConfig: removed retired extension $_pi_agent_dir/extensions/$_n (this repo declared it until it was renamed; the content is in git)" >&2
              fi
            fi
          done

          # Same rule for extensions, but reported instead of deleted: an
          # extension is code somebody wrote, and rm -rf on switch is the wrong
          # first move for something this repo only just started declaring. Add the
          # file to piExtensionNames (and vendor it under ./pi/extensions/) to
          # silence the line -- or to piForeignExtensionNames if another tool owns
          # it and has to keep writing it. piExtensionDirNames names the
          # directories this repo links a config into instead of an extension, so
          # the walk does not report its own output as drift.
          _pi_extension_names=" ${lib.concatStringsSep " " (piExtensionNames ++ piExtensionDirNames)} "
          _pi_foreign_extension_names=" ${lib.concatStringsSep " " piForeignExtensionNames} "
          if [ -d "$_pi_agent_dir/extensions" ]; then
            (
              cd "$_pi_agent_dir/extensions" || exit 0
              for _n in *; do
                [ -e "$_n" ] || continue
                case "$_pi_foreign_extension_names" in *" $_n "*) continue ;; esac
                case "$_pi_extension_names" in *" $_n "*) continue ;; esac
                echo "piAgentConfig: undeclared pi extension $_pi_agent_dir/extensions/$_n -- vendor it under modules/home-manager/pi/extensions/ and add it to piExtensionNames, or add it to piForeignExtensionNames if another tool installs it" >&2
              done
            )
          fi

          # ~/.pi/agent/agents: pi-subagents user-scope agent files. This repo
          # owns only the generated egm-* personas, so the check is scoped to that
          # prefix and reports instead of deleting -- a hand-made persona would
          # shadow a declared one by runtime name and nothing else would say so.
          _pi_agent_names=" ${lib.concatStringsSep " " (map (p: p.name) piEgm.personas)} "
          if [ -d "$_pi_agent_dir/agents" ]; then
            (
              cd "$_pi_agent_dir/agents" || exit 0
              for _n in egm-*.md; do
                [ -e "$_n" ] || continue
                case "$_pi_agent_names" in *" ''${_n%.md} "*) continue ;; esac
                echo "piAgentConfig: undeclared egm agent $_pi_agent_dir/agents/$_n -- it shadows a generated persona; change `personas` in modules/home-manager/pi/egm.nix or remove the file" >&2
              done
            )
          fi

          # ~/.agents/skills: the cross-agent Agent Skills layout. pi scans it as
          # a user skill root and Codex reads it too, so this repo does not own the
          # directory outright -- an entry pi does not declare may belong to Codex.
          # The rule is therefore the narrow one, and matches the extensions rule
          # above: delete only what collides with a name pi vendors, report the
          # rest. Shared links are skipped here because the step below owns them.
          #
          # A copy of a vendored name is deleted for the same reason the
          # ~/.pi/agent/skills pruner deletes: it is a startup collision warning
          # and an unaccountable version of that skill in the routing table. On
          # 2026-10-24 that was the `skills`-CLI-era superpowers clone at
          # ~/.codex/superpowers, v6.2.0, beating the pin declared above.
          _pi_cross_agent_dir="${config.home.homeDirectory}/.agents"
          _pi_vendored_names=" ${lib.concatStringsSep " " piSkillNames} "
          _pi_shared_names=" ${lib.concatStringsSep " " piSharedAgentSkillNames} "
          if [ -d "$_pi_cross_agent_dir/skills" ]; then
            (
              cd "$_pi_cross_agent_dir/skills" || exit 0
              for _n in *; do
                # -L as well as -e: a dangling link is still a routing-table entry
                # that resolves to nothing, and `continue` on -e alone keeps it
                # forever because nothing else ever looks at it.
                [ -e "$_n" ] || [ -L "$_n" ] || continue
                case "$_pi_shared_names" in *" $_n "*) continue ;; esac
                case "$_pi_vendored_names" in
                  *" $_n "*)
                    echo "piAgentConfig: removing copy of pi-owned skill $_pi_cross_agent_dir/skills/$_n" >&2
                    rm -rf "$_n"
                    ;;
                  *)
                    echo "piAgentConfig: undeclared entry $_pi_cross_agent_dir/skills/$_n left alone -- declare it in piVendoredSkills or piSharedAgentSkillLinks, or remove it" >&2
                    ;;
                esac
              done
            )
          fi

          # A real directory where a declared link belongs is left alone and
          # named, and the switch keeps going: it is somebody's checkout, and
          # failing the whole activation over one skill would take the rest of the
          # home environment down with it. Same contract as the extensions report.
          #
          # $1 destination, $2 source, $3 optional "require-parent": with it, a
          # missing parent means that agent is not installed on this host, and its
          # home is not this module's to create.
          _pi_skill_link() {
            _dst="$1"
            _src="$2"
            # Two apostrophes before the dollar-brace are how an indented Nix
            # string spells a literal one. Left unescaped it parses as an
            # interpolation and emits its value into the script instead: the
            # guard below turns into dead code and no build error says so. A bare
            # $3, on the other hand, aborts the whole activation under `set -u`
            # on the first call with no third argument -- which is what this is.
            if [ "''${3:-}" = "require-parent" ] && [ ! -d "$(dirname "$_dst")" ]; then
              return 0
            fi
            if [ -e "$_dst" ] && [ ! -L "$_dst" ]; then
              echo "piAgentConfig: WARNING $_dst is a real directory, not the declared link to $_src -- replace it by hand" >&2
              return 0
            fi
            mkdir -p "$(dirname "$_dst")"
            ln -sfn "$_src" "$_dst"
            # Normal on the first switch on a new machine: pi clones the package on
            # its own startup, so the link resolves from the next start onward.
            [ -e "$_dst" ] || echo "piAgentConfig: $_dst points at $_src, which does not exist yet -- pi creates it on next start" >&2
          }
          ${piSkillLinkCommands}
          if [ -e "$_pi_cross_agent_dir/.skill-lock.json" ]; then
            echo "piAgentConfig: removing legacy $_pi_cross_agent_dir/.skill-lock.json" >&2
            rm -f "$_pi_cross_agent_dir/.skill-lock.json"
          fi
        '';
  };

  # pi's update check is meaningless here either way. The nixpkgs
  # `pi-coding-agent` that provides the binary prefixes fd and ripgrep onto PATH
  # and stops there, and the version moves when the `unstable` input moves, not
  # when upstream publishes -- so `pi` must not phone home on every start. (The
  # upstream flake wrapper this briefly replaced was thinner still; see the `pi`
  # note in flake.nix.) Gated on `piEnable` rather than `!configOnly`, because configOnly
  # hosts (the coder workspaces) take the binary from the workspace image but run
  # the same agent, so they want these too.
  home.sessionVariables = lib.optionalAttrs piEnable {
    PI_TELEMETRY = "0";
    PI_SKIP_VERSION_CHECK = "1";
  };
}
