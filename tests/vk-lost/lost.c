// SPDX-License-Identifier: MIT
// Item VK-LOST-HANG: what a guest Vulkan program sees when the page's WebGPU device is lost. Talks to the ICD without the
// loader (no package needed). Usage: lost many | loop | new. One line: "LOST <mode> ..." (tests/vk-lost.mjs reads it).
// many: 2048 VkBuffers of 16 MiB that never get memory (the CTS's max_concurrent.buffer_storage_large), then one real copy
// loop: copies until a call fails, then every other way to wait: each must give VK_ERROR_DEVICE_LOST (-4) at once
// new:  instance, device, one copy
#define VK_NO_PROTOTYPES
#include <vulkan/vulkan.h>
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static PFN_vkGetInstanceProcAddr gipa;
static VkInstance inst;
static VkDevice dev;
static const char *mode;
static double t0;
#define IP(name) PFN_##name name = (PFN_##name)gipa(inst, #name)
#define DP(name) PFN_##name name = (PFN_##name)vkGetDeviceProcAddr(dev, #name)

static double now(void)
{
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec + t.tv_nsec / 1e9;
}
static void die(const char *what, int r)
{
	printf("LOST %s stopped at %s result=%d s=%.1f\n", mode, what, r, now() - t0);
	exit(1);
}
#define CK(x, what) do { VkResult r_ = (x); if (r_ != VK_SUCCESS) die(what, r_); } while (0)

int main(int argc, char **argv)
{
	mode = argc > 1 ? argv[1] : "new";
	t0 = now();
	setvbuf(stdout, NULL, _IOLBF, 0);
	void *lib = dlopen("/usr/lib/kw/libvulkan_kw.so", RTLD_NOW);
	if (!lib) die(dlerror(), 0);
	gipa = (PFN_vkGetInstanceProcAddr)dlsym(lib, "vk_icdGetInstanceProcAddr");
	PFN_vkCreateInstance vkCreateInstance = (PFN_vkCreateInstance)gipa(NULL, "vkCreateInstance");
	VkApplicationInfo ai = { .sType = VK_STRUCTURE_TYPE_APPLICATION_INFO, .apiVersion = VK_API_VERSION_1_1 };
	VkInstanceCreateInfo ici = { .sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO, .pApplicationInfo = &ai };
	CK(vkCreateInstance(&ici, NULL, &inst), "vkCreateInstance");
	IP(vkEnumeratePhysicalDevices); IP(vkCreateDevice); IP(vkGetDeviceProcAddr); IP(vkGetPhysicalDeviceMemoryProperties);
	uint32_t np = 1; VkPhysicalDevice pd;
	vkEnumeratePhysicalDevices(inst, &np, &pd);
	if (!np) die("vkEnumeratePhysicalDevices", 0);
	float prio = 1;
	VkDeviceQueueCreateInfo qci = { .sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO, .queueCount = 1, .pQueuePriorities = &prio };
	VkDeviceCreateInfo dci = { .sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO, .queueCreateInfoCount = 1, .pQueueCreateInfos = &qci };
	CK(vkCreateDevice(pd, &dci, NULL, &dev), "vkCreateDevice");
	DP(vkGetDeviceQueue); DP(vkCreateCommandPool); DP(vkAllocateCommandBuffers); DP(vkBeginCommandBuffer); DP(vkEndCommandBuffer);
	DP(vkCreateBuffer); DP(vkDestroyBuffer); DP(vkGetBufferMemoryRequirements); DP(vkAllocateMemory); DP(vkBindBufferMemory); DP(vkMapMemory);
	DP(vkCmdCopyBuffer); DP(vkCreateFence); DP(vkResetFences); DP(vkQueueSubmit); DP(vkWaitForFences); DP(vkGetFenceStatus);
	DP(vkQueueWaitIdle); DP(vkDeviceWaitIdle);
	VkQueue q; vkGetDeviceQueue(dev, 0, 0, &q);

	static VkBuffer many[2048];
	int nmany = strcmp(mode, "many") ? 0 : 2048;
	for (int i = 0; i < nmany; i++) {
		VkBufferCreateInfo c = { .sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO, .size = 16 << 20, .usage = VK_BUFFER_USAGE_STORAGE_BUFFER_BIT };
		CK(vkCreateBuffer(dev, &c, NULL, &many[i]), "vkCreateBuffer");
	}

	VkBuffer buf[2]; VkDeviceMemory mem[2]; uint32_t *map[2];
	VkPhysicalDeviceMemoryProperties mp; vkGetPhysicalDeviceMemoryProperties(pd, &mp);
	for (int i = 0; i < 2; i++) {
		VkBufferCreateInfo c = { .sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO, .size = 4096, .usage = i ? VK_BUFFER_USAGE_TRANSFER_DST_BIT : VK_BUFFER_USAGE_TRANSFER_SRC_BIT };
		CK(vkCreateBuffer(dev, &c, NULL, &buf[i]), "vkCreateBuffer");
		VkMemoryRequirements mr; vkGetBufferMemoryRequirements(dev, buf[i], &mr);
		uint32_t mt = 0, want = VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;
		while (mt < mp.memoryTypeCount && !((mr.memoryTypeBits >> mt & 1) && (mp.memoryTypes[mt].propertyFlags & want) == want)) mt++;
		VkMemoryAllocateInfo mai = { .sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO, .allocationSize = mr.size, .memoryTypeIndex = mt };
		CK(vkAllocateMemory(dev, &mai, NULL, &mem[i]), "vkAllocateMemory");
		CK(vkBindBufferMemory(dev, buf[i], mem[i], 0), "vkBindBufferMemory");
		CK(vkMapMemory(dev, mem[i], 0, VK_WHOLE_SIZE, 0, (void **)&map[i]), "vkMapMemory");
	}
	VkCommandPoolCreateInfo pci = { .sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO };
	VkCommandPool pool; CK(vkCreateCommandPool(dev, &pci, NULL, &pool), "vkCreateCommandPool");
	VkCommandBufferAllocateInfo cai = { .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO, .commandPool = pool, .level = VK_COMMAND_BUFFER_LEVEL_PRIMARY, .commandBufferCount = 1 };
	VkCommandBuffer cb; CK(vkAllocateCommandBuffers(dev, &cai, &cb), "vkAllocateCommandBuffers");
	VkCommandBufferBeginInfo cbi = { .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO };
	CK(vkBeginCommandBuffer(cb, &cbi), "vkBeginCommandBuffer");
	VkBufferCopy bc = { 0, 0, 4096 };
	vkCmdCopyBuffer(cb, buf[0], buf[1], 1, &bc);
	CK(vkEndCommandBuffer(cb), "vkEndCommandBuffer");
	VkFenceCreateInfo fci = { .sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO };
	VkFence f; CK(vkCreateFence(dev, &fci, NULL, &f), "vkCreateFence");
	VkSubmitInfo si = { .sType = VK_STRUCTURE_TYPE_SUBMIT_INFO, .commandBufferCount = 1, .pCommandBuffers = &cb };

	int loop = !strcmp(mode, "loop"), copies = 0;
	do {
		for (int i = 0; i < 1024; i++) map[0][i] = copies * 7919 + i;
		VkResult r = vkQueueSubmit(q, 1, &si, f);
		if (r == VK_SUCCESS) r = vkWaitForFences(dev, 1, &f, VK_TRUE, UINT64_MAX);
		if (r != VK_SUCCESS) {
			if (!loop) die("the copy", r);
			double t = now();
			int w = vkWaitForFences(dev, 1, &f, VK_TRUE, UINT64_MAX), g = vkGetFenceStatus(dev, f), s = vkQueueSubmit(q, 1, &si, VK_NULL_HANDLE);
			int qi = vkQueueWaitIdle(q), di = vkDeviceWaitIdle(dev);
			printf("LOST loop first=%d WaitForFences=%d GetFenceStatus=%d QueueSubmit=%d QueueWaitIdle=%d DeviceWaitIdle=%d s=%.1f\n", r, w, g, s, qi, di, now() - t);
			return 0;
		}
		if (memcmp(map[0], map[1], 4096)) die("the copied data", copies);
		CK(vkResetFences(dev, 1, &f), "vkResetFences");
		if (++copies == 5 && loop) printf("LOOPING\n");
	} while (loop && now() - t0 < 120);
	for (int i = 0; i < nmany; i++) vkDestroyBuffer(dev, many[i], NULL);
	CK(vkDeviceWaitIdle(dev), "vkDeviceWaitIdle");
	printf("LOST %s ok copies=%d s=%.1f\n", mode, copies, now() - t0);
	return 0;
}
