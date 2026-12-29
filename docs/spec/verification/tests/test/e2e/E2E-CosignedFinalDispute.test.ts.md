# E2E-CosignedFinalDispute.test.ts

Test file: [test/e2e/E2E-CosignedFinalDispute.test.ts](../../../../../../../test/e2e/E2E-CosignedFinalDispute.test.ts)
Exercises: [DisputeAgreementService](../../../../implementation/source/src/rpc/network/services/disputeAgreement/DisputeAgreementService.ts.md), [DisputeManager](../../../../implementation/source/src/disputeManager/DisputeManager.ts.md), [DisputeBuilder](../../../../implementation/source/src/disputeManager/DisputeBuilder.ts.md), [EventHandler](../../../../implementation/source/src/eventHandlers/EventHandler.ts.md)

## Overview

Full sessions negotiate over the real transport and upload to the real chain. The oracles are the dispute events of the fork and the signers in them, the member set of the new fork, its snapshot on chain, the slashes, and for the leave of two members the amount paid out.

## Tests

- `a double-signer is slashed in the transaction of the final dispute the other members signed → no window runs, the fork settles without it`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P1
- `the next writer lets its turn pass and stays online → every member signs its timeout and one final dispute removes it`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P2
- `the writer signs its own timeout and then posts a late block while the final dispute is in flight → the chain still takes that final dispute, and it removes the writer`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P18
- `a leave is the only reason → the leaver uploads first, then the members sign a final dispute that ends the window early`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P1
- `every member leaves at once → one final dispute removes and pays them all, and the channel closes`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P21
- `two members leave at once → each uploads its own leave into the open window, and one final dispute removes both and pays them`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P10
- `one member is frozen a block behind the others → all sign the merged view at the newer block and its own proof stays at the older one`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P8
- `a member is silent during the negotiation → no final dispute, and the window gives the same outcome`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P2
- `one member breaks the merge rule → no final dispute, and the window gives the same outcome`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P3
- `the named disputer leaves in a view that also has a slash and withholds the final dispute → another member uploads it, and the fork settles`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P3
- `a member signs the final dispute and then uploads a contradicting ordinary one → a holder uploads the final dispute into the window and it settles the fork`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P8
- `the frozen next writer gets no signatures before its chain point → it uploads its own dispute there, and the fork settles`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P4
- `a member withholds its signature and is then slashed on chain → it is not required any more, the other signatures finalize the dispute, and a second final dispute removes it from the successor`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P6
- `a pending joiner audits the views and signs → the final dispute removes the leaver and seats the joiner`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P7
- `the next writer lets its turn pass while a joiner is pending → the joiner signs the dispute with the timeout, and it removes the writer and seats the joiner`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P18
- `a pending joiner signs nothing → no final dispute, and the window removes the leaver and seats the joiner`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P5
- `the final dispute has the bytes of an ordinary dispute already in the window → it still settles the fork and the snapshot is posted`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P12
- `the final dispute settles the fork while an ordinary dispute with a timeout is audited → no fraud proof is kept, nobody is killed or slashed`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P13
- `the first participant of the new fork posts no snapshot → another one posts it two blocks later`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P14
- `the participants hide a block from a pending joiner → its own dispute names its join and no timeout, and it is not slashed`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P7
- `a snapshot of the fork reaches the chain between the signatures and the upload → the fork settles`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P9
- `a member installs the successor after the others shared their views of it → it takes those views at the install, and every required member signs one final dispute of the successor`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P35
- `a pending joiner lacks data that the audit of the views needs → it merges nothing, there is no final dispute, and the window removes the leaver and seats the joiner`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P17
- `Alice hides her block from Bob, so Bob times out Alice and Charlie times out Bob, and all three share their views → nobody signs a merged dispute, and the window removes Alice`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P24
- `the others finalize a dispute while a newcomer is seated off chain only and holds its last block → the newcomer installs the successor, stays seated and writes on it`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P20
- `the others finalize a dispute whose last block a newcomer seated off chain only never got → the newcomer replays the dispute's proof, installs the successor, stays seated and writes on it`: REQ-DISPUTE-PIPE-5-RZZB48.T4.P12
- `a member opens the window with an invalid dispute → it is killed and slashed, and the others' final dispute settles the fork`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P18
- `the members leave a join out of their blocks past its bound → the joiner's dispute becomes one final dispute, which seats it with its deposit`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P19
- `the exit snapshot of a member that wrote its leave never reaches the chain → its own dispute opens the window, a final dispute ends it early, and the exit is paid once`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P20
- `a final dispute settles a fork with no window before it → a synced spectator installs the successor, stays synced and follows its blocks`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P21
