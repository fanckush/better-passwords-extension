// One executable, three roles. Opened by the user, it is the setup window. Started by launchd with
// --agent (see Resources/io.github.fanckush.betterpasswords.agent.plist), it is the headless agent. The setup
// and the agent share one code signature, so the Accessibility permission granted in setup is the agent's too.
// Started by the agent with --hide-my-email, it shows Apple's Hide My Email sheet once (see HideMyEmailSheet).

import Foundation

if CommandLine.arguments.contains("--agent") {
    Agent.run()
} else if CommandLine.arguments.contains(HideMyEmailSheet.checkFlag) {
    HideMyEmailSheet.check()
} else if let flag = CommandLine.arguments.firstIndex(of: HideMyEmailSheet.showFlag) {
    HideMyEmailSheet.run(hostname: CommandLine.arguments.dropFirst(flag + 1).first ?? "")
} else {
    CompanionApp.main()
}
