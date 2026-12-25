/**
 * Releasing gives up ownership of a network but keeps its database row,
 * so an admin can assign it to someone else without losing member data.
 */
jest.mock("~/utils/ztApi", () => ({ ZT_FOLDER: "/var/lib/zerotier-one" }));
jest.mock("~/server/db", () => ({
	prisma: {
		network: { findUnique: jest.fn(), updateMany: jest.fn() },
		userOrganizationRole: { findFirst: jest.fn() },
		activityLog: { create: jest.fn() },
	},
}));

import { appRouter } from "~/server/api/root";
import { prisma } from "~/server/db";
import type { Session } from "~/lib/authTypes";

const findNetwork = prisma.network.findUnique as jest.Mock;
const updateNetworks = prisma.network.updateMany as jest.Mock;
const findRole = prisma.userOrganizationRole.findFirst as jest.Mock;
const logActivity = prisma.activityLog.create as jest.Mock;

const NWID = "5686b90640db97c7";

const release = () =>
	appRouter
		.createCaller({
			session: { user: { id: "user-a", role: "USER" } } as unknown as Session,
			wss: null,
			prisma: prisma as never,
			res: null,
			req: null,
		})
		.network.releaseNetwork({ nwid: NWID });

describe("network.releaseNetwork", () => {
	beforeEach(() => {
		findNetwork.mockReset().mockResolvedValue({ authorId: "user-a" });
		updateNetworks.mockReset().mockResolvedValue({ count: 1 });
		findRole.mockReset();
		logActivity.mockReset();
	});

	it("removes the owner of a personal network", async () => {
		await release();

		expect(updateNetworks).toHaveBeenCalledWith({
			where: { nwid: NWID, authorId: "user-a", organizationId: null },
			data: { authorId: null, organizationId: null },
		});
		expect(logActivity).toHaveBeenCalledTimes(1);
	});

	it("rejects a user who does not own the network", async () => {
		findNetwork.mockResolvedValue({ authorId: "user-b" });

		await expect(release()).rejects.toThrow("do not have access");
		expect(updateNetworks).not.toHaveBeenCalled();
		expect(logActivity).not.toHaveBeenCalled();
	});

	it("lets an organization admin release its network", async () => {
		findNetwork.mockResolvedValue({ authorId: null, organizationId: "org-1" });
		findRole.mockResolvedValue({ role: "ADMIN" });

		await release();

		expect(updateNetworks).toHaveBeenCalledWith({
			where: { nwid: NWID, organizationId: "org-1" },
			data: { authorId: null, organizationId: null },
		});
		expect(logActivity).toHaveBeenCalledWith({
			data: expect.objectContaining({ organizationId: "org-1" }),
		});
	});

	it.each(["USER", "READ_ONLY"])("rejects an organization %s", async (role) => {
		findNetwork.mockResolvedValue({ authorId: null, organizationId: "org-1" });
		findRole.mockResolvedValue({ role });

		await expect(release()).rejects.toThrow("required permission");
		expect(updateNetworks).not.toHaveBeenCalled();
		expect(logActivity).not.toHaveBeenCalled();
	});
});
