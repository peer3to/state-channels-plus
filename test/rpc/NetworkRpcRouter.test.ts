import {
    assertParticipantRequestAccounting,
    assertGuestAccounting,
    assertAcknowledgmentRateAccounting,
    assertRejectedFrameAccounting,
    assertGuardRateAccounting,
    assertHandshakeRateAccounting,
    assertDisposedManagerLateTransport,
    assertInternalClosedAdmission,
    assertNetworkClosedAdmission,
    assertNetworkByteForwarding,
    assertNetworkRouterOwnership,
    assertUnauthenticatedTransportCleanup
} from "@test/fixtures/NetworkRpcRouterFixture";

describe("NetworkRpcRouter", () => {
    it("charges deferred participant dispute execution and its reply as critical after proof", async () => {
        await assertParticipantRequestAccounting("deferred");
    });
    it("charges a participant dispute request and reply as critical", async () => {
        await assertParticipantRequestAccounting("dispute");
    });
    it("charges a participant spectate request and reply as critical", async () => {
        await assertParticipantRequestAccounting("spectate");
    });
    it("charges an authenticated guest block confirmation as optional", async () => {
        await assertGuestAccounting("block");
    });
    it("charges an acknowledgment received from an authenticated guest as optional", async () => {
        await assertGuestAccounting("ack");
    });
    it("counts the UTF-8 bytes of a malformed envelope once before closing the connection", async () => {
        await assertRejectedFrameAccounting("malformed");
    });
    it("counts oversized receipts once before closing the connection", async () => {
        await assertRejectedFrameAccounting("oversized");
    });
    it("keeps both acknowledgments critical when one peer authenticates before sending", async () => {
        await assertAcknowledgmentRateAccounting();
    });
    it("charges receipt but no execution when authentication guards refuse a request", async () => {
        await assertGuardRateAccounting();
    });
    it("accounts for a signed challenge and correlated reply in the critical class", async () => {
        await assertHandshakeRateAccounting();
    });
    it("closes registered unauthenticated transports when its manager is disposed", async () => {
        await assertUnauthenticatedTransportCleanup();
    });
    it("gives the real SDK manager one router shared by services and loopback", async () => {
        await assertNetworkRouterOwnership();
    });
    it("converts WebRTC strings Buffer and Uint8Array before router ingress", async () => {
        await assertNetworkByteForwarding();
    });
    it("ignores internal messages after close at both receive entry points", async () => {
        await assertInternalClosedAdmission();
    });
    it("drops network frames on a closed transport before dispatch or logging", async () => {
        await assertNetworkClosedAdmission();
    });
    it("a disposed manager closes a late transport at registration and drops its inbound frames", async () => {
        await assertDisposedManagerLateTransport();
    });
});
