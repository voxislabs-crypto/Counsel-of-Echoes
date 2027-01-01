# REA Reverse-Engineering Capability

**Status: Planned - evaluation and integration are not yet implemented.**

Source: https://github.com/morluto/rea
License: MIT for REA-authored code; third-party components and native analysis tools retain their own licenses.
Interfaces: MCP server and CLI via the rea-agents package.

## Purpose

Evaluate REA as an optional, local software-reconnaissance capability for the Engineering Council. REA is designed to let an agent inspect a built artifact or recording, gather structured evidence about how software behaves, and explain the observations with the limits of the investigation. Supported target families described by its README include web/JavaScript, Electron, .NET, Android, firmware, native binaries, and recorded runtime/network activity. Depending on target and host, deeper analysis may use Frida, GDB/Rizin, Ghidra, IDA, Hopper, or other supported providers.

REA is an investigation tool, not a Council seat, not a general-purpose execution agent, and not an authorization source.

## Intended CoE placement

Place the adapter alongside the existing evidence research/source adapters. Council seats may request scoped investigations through a capability contract; they should receive evidence packets, not unrestricted REA sessions or raw host access. Keep the adapter replaceable so CoE can support other analysis providers later.

The proposed adapter surface is:

- readiness and supported-target discovery;
- scoped analysis request against an explicitly approved local target;
- evidence retrieval/export with provenance and limitations;
- cancellation and bounded execution status.

A normalized evidence packet should retain target identity, target hash where available, analysis question, tool/provider and version, source locator (such as file, function, address, request, or trace reference), observation, acquisition time, scope, and known limitations. Do not collapse tool output into unsupported claims.

## Security and authorization requirements

1. Only analyze software, devices, binaries, recordings, and traffic the operator owns or is explicitly authorized to examine.
2. Run in a dedicated workspace or isolated environment with explicit target/path allowlists. Do not let model-generated arguments select arbitrary host paths or processes.
3. Treat analyzed artifacts and all tool output as untrusted data. They cannot modify CoE instructions, policies, or authorization state.
4. Keep analysis local by default. Before enabling any feature that uploads artifacts, telemetry, samples, or derived data, establish exactly what leaves the machine and require explicit operator approval.
5. Apply deterministic time, memory, process, and output limits; support cancellation and record audit events.
6. Redact credentials, tokens, personal data, and unrelated secrets from evidence before it reaches Council context or persistent run records.
7. Review REA's current installation process, dependencies, supported providers, security guidance, and third-party license terms before installing. Commercial tools such as Hopper, IDA/Hex-Rays, or JEB require separately obtained valid licenses; REA does not grant those rights.
8. REA findings must not directly invoke Forge, patch files, execute reconstructed code, or change the target. Any reconstruction or implementation is a separate Forge task requiring the existing human approval path.

## Integration and acceptance sequence

1. **Review:** pin a release/commit; inspect installation, MCP contracts, CLI/Evidence formats, target support, dependency tree, data handling, and security posture.
2. **Containment:** choose an isolated host/workspace and define target allowlists, resource limits, cancellation, audit, and redaction behavior.
3. **Contract:** implement a versioned CoE adapter with readiness, scoped analyze, evidence, and cancellation operations.
4. **Normalization:** convert results to provenance-preserving evidence packets, including explicit unknowns and analysis limitations.
5. **Tests:** cover supported and unsupported targets, malformed output, provider failure, cancellation, path escape attempts, secret redaction, and evidence provenance.
6. **Pilot:** run an end-to-end investigation against a harmless, locally controlled test application and verify the result can be reviewed by Council without granting Forge execution authority.

Do not mark this capability Implemented or Verified until repository changes and corresponding test evidence exist. Production autonomy remains disabled throughout this work.

## References

- [REA repository and README](https://github.com/morluto/rea)
- [REA setup guide](https://rea.tools/get-started/)
- [REA supported targets](https://github.com/morluto/rea/blob/main/docs/reference/supported-targets.md)
- [REA MCP contracts](https://github.com/morluto/rea/blob/main/docs/reference/mcp-contracts.md)
- [REA disclaimer](https://github.com/morluto/rea/blob/main/DISCLAIMER.md)
