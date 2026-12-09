// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import { ethers as hre } from "hardhat";

/** `increment()` mined at a block, and the value set by a transaction mined after it. */
export async function incrementThenSet() {
    const factory = await hre.getContractFactory("SimpleNumberStorage");
    const storage = await factory.deploy();
    await storage.waitForDeployment();
    const increment = await storage.increment();
    const receipt = await increment.wait();
    await (await storage.setValue(10)).wait();
    return { increment, receipt: receipt! };
}
