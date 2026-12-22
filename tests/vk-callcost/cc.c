// SPDX-License-Identifier: MIT
// Item ICD-CALLCOST (manager 22/12): ns per recorded Vulkan call in the page's Linux, through the loader and the guest ICD,
// against an empty loader-dispatched call (vkCmdPipelineBarrier, a no-op in the ICD) and a bare 28-byte record append.
// Nothing is submitted. Output lines: "CC <name> <ns per call>".
#define VK_NO_PROTOTYPES
#include <vulkan/vulkan.h>
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define N 100000
static PFN_vkGetInstanceProcAddr gipa;
static VkInstance inst;
static VkDevice dev;
#define IP(name) PFN_##name name = (PFN_##name)gipa(inst, #name)
#define DP(name) PFN_##name name = (PFN_##name)vkGetDeviceProcAddr(dev, #name)

static double now_ns(void)
{
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec * 1e9 + t.tv_nsec;
}
static void die(const char *what, VkResult r)
{
	printf("CCERR %s %d\n", what, r);
	exit(1);
}
#define CK(x, what) do { VkResult r_ = (x); if (r_ != VK_SUCCESS) die(what, r_); } while (0)

int main(void)
{
	void *lib = dlopen("libvulkan.so.1", RTLD_NOW);
	if (!lib) { printf("CCERR dlopen %s\n", dlerror()); return 1; }
	gipa = (PFN_vkGetInstanceProcAddr)dlsym(lib, "vkGetInstanceProcAddr");
	PFN_vkCreateInstance vkCreateInstance = (PFN_vkCreateInstance)gipa(NULL, "vkCreateInstance");
	VkApplicationInfo ai = { .sType = VK_STRUCTURE_TYPE_APPLICATION_INFO, .apiVersion = VK_API_VERSION_1_1 };
	VkInstanceCreateInfo ici = { .sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO, .pApplicationInfo = &ai };
	CK(vkCreateInstance(&ici, NULL, &inst), "vkCreateInstance");
	IP(vkEnumeratePhysicalDevices); IP(vkCreateDevice); IP(vkGetDeviceProcAddr); IP(vkGetPhysicalDeviceMemoryProperties);
	uint32_t np = 1; VkPhysicalDevice pd;
	vkEnumeratePhysicalDevices(inst, &np, &pd);
	if (!np) die("no physical device", 0);
	float prio = 1;
	VkDeviceQueueCreateInfo qci = { .sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO, .queueCount = 1, .pQueuePriorities = &prio };
	VkDeviceCreateInfo dci = { .sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO, .queueCreateInfoCount = 1, .pQueueCreateInfos = &qci };
	CK(vkCreateDevice(pd, &dci, NULL, &dev), "vkCreateDevice");
	DP(vkCreateCommandPool); DP(vkAllocateCommandBuffers); DP(vkBeginCommandBuffer); DP(vkEndCommandBuffer); DP(vkResetCommandBuffer);
	DP(vkCreateDescriptorSetLayout); DP(vkCreatePipelineLayout); DP(vkCreateDescriptorPool); DP(vkAllocateDescriptorSets);
	DP(vkCreateBuffer); DP(vkGetBufferMemoryRequirements); DP(vkAllocateMemory); DP(vkBindBufferMemory); DP(vkUpdateDescriptorSets);
	DP(vkCmdPipelineBarrier); DP(vkCmdDrawIndexed); DP(vkCmdBindDescriptorSets); DP(vkCmdPushConstants); DP(vkCmdSetScissor);

	VkCommandPoolCreateInfo pci = { .sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO, .flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT };
	VkCommandPool pool; CK(vkCreateCommandPool(dev, &pci, NULL, &pool), "pool");
	VkCommandBufferAllocateInfo cai = { .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO, .commandPool = pool, .level = VK_COMMAND_BUFFER_LEVEL_PRIMARY, .commandBufferCount = 1 };
	VkCommandBuffer cb; CK(vkAllocateCommandBuffers(dev, &cai, &cb), "cb");

	// two sets like GZDoom: each a dynamic uniform buffer
	VkDescriptorSetLayoutBinding lb = { 0, VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER_DYNAMIC, 1, VK_SHADER_STAGE_VERTEX_BIT, NULL };
	VkDescriptorSetLayoutCreateInfo lci = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO, .bindingCount = 1, .pBindings = &lb };
	VkDescriptorSetLayout sl; CK(vkCreateDescriptorSetLayout(dev, &lci, NULL, &sl), "dsl");
	VkDescriptorSetLayout sls[2] = { sl, sl };
	VkPushConstantRange pcr = { VK_SHADER_STAGE_VERTEX_BIT, 0, 64 };
	VkPipelineLayoutCreateInfo plci = { .sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO, .setLayoutCount = 2, .pSetLayouts = sls, .pushConstantRangeCount = 1, .pPushConstantRanges = &pcr };
	VkPipelineLayout pl; CK(vkCreatePipelineLayout(dev, &plci, NULL, &pl), "pl");
	VkDescriptorPoolSize ps = { VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER_DYNAMIC, 2 };
	VkDescriptorPoolCreateInfo dpci = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO, .maxSets = 2, .poolSizeCount = 1, .pPoolSizes = &ps };
	VkDescriptorPool dp; CK(vkCreateDescriptorPool(dev, &dpci, NULL, &dp), "dp");
	VkDescriptorSetAllocateInfo dsai = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO, .descriptorPool = dp, .descriptorSetCount = 2, .pSetLayouts = sls };
	VkDescriptorSet ds[2]; CK(vkAllocateDescriptorSets(dev, &dsai, ds), "ds");
	VkBufferCreateInfo bci = { .sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO, .size = 1 << 20, .usage = VK_BUFFER_USAGE_UNIFORM_BUFFER_BIT };
	VkBuffer buf; CK(vkCreateBuffer(dev, &bci, NULL, &buf), "buf");
	VkMemoryRequirements mr; vkGetBufferMemoryRequirements(dev, buf, &mr);
	VkPhysicalDeviceMemoryProperties mp; vkGetPhysicalDeviceMemoryProperties(pd, &mp);
	uint32_t mt = 0;
	for (uint32_t i = 0; i < mp.memoryTypeCount; i++)
		if ((mr.memoryTypeBits & (1u << i)) && (mp.memoryTypes[i].propertyFlags & VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT)) { mt = i; break; }
	VkMemoryAllocateInfo mai = { .sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO, .allocationSize = mr.size, .memoryTypeIndex = mt };
	VkDeviceMemory mem; CK(vkAllocateMemory(dev, &mai, NULL, &mem), "mem");
	CK(vkBindBufferMemory(dev, buf, mem, 0), "bind");
	VkDescriptorBufferInfo bi = { buf, 0, 256 };
	VkWriteDescriptorSet wr[2] = {
		{ .sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, .dstSet = ds[0], .descriptorCount = 1, .descriptorType = VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER_DYNAMIC, .pBufferInfo = &bi },
		{ .sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, .dstSet = ds[1], .descriptorCount = 1, .descriptorType = VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER_DYNAMIC, .pBufferInfo = &bi } };
	vkUpdateDescriptorSets(dev, 2, wr, 0, NULL);
	VkCommandBufferBeginInfo cbi = { .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO };
	float pc[16] = { 0 };
	VkRect2D sc = { { 0, 0 }, { 640, 400 } };
	double t0, t;

#define BENCH(name, body) do { \
		vkResetCommandBuffer(cb, 0); vkBeginCommandBuffer(cb, &cbi); \
		for (int i = 0; i < 1000; i++) { body; } /* warm up: grows the record buffer, compiles the code */ \
		vkResetCommandBuffer(cb, 0); vkBeginCommandBuffer(cb, &cbi); \
		t0 = now_ns(); \
		for (int i = 0; i < N; i++) { body; } \
		t = now_ns() - t0; vkEndCommandBuffer(cb); \
		printf("CC %s %.1f\n", name, t / N); fflush(stdout); \
	} while (0)

	BENCH("empty(PipelineBarrier)", vkCmdPipelineBarrier(cb, VK_PIPELINE_STAGE_ALL_COMMANDS_BIT, VK_PIPELINE_STAGE_ALL_COMMANDS_BIT, 0, 0, NULL, 0, NULL, 0, NULL));
	BENCH("DrawIndexed(no sets)", vkCmdDrawIndexed(cb, 3, 1, 0, 0, 0));
	BENCH("PushConstants(64B)", vkCmdPushConstants(cb, pl, VK_SHADER_STAGE_VERTEX_BIT, 0, 64, pc));
	BENCH("SetScissor", vkCmdSetScissor(cb, 0, 1, &sc));
	uint32_t off;
	BENCH("BindDescriptorSets(same)", off = 0; vkCmdBindDescriptorSets(cb, VK_PIPELINE_BIND_POINT_GRAPHICS, pl, 0, 1, &ds[0], 1, &off));
	BENCH("BindDescriptorSets(new offset)", off = (i & 1023) * 256; vkCmdBindDescriptorSets(cb, VK_PIPELINE_BIND_POINT_GRAPHICS, pl, 0, 1, &ds[0], 1, &off));
	BENCH("DrawIndexed(after new offset)", off = (i & 1023) * 256; vkCmdBindDescriptorSets(cb, VK_PIPELINE_BIND_POINT_GRAPHICS, pl, 0, 1, &ds[0], 1, &off); vkCmdDrawIndexed(cb, 3, 1, 0, 0, 0));
	BENCH("GZDoom-like draw (2 binds, push, scissor, draw)",
	      off = (i & 1023) * 256;
	      vkCmdBindDescriptorSets(cb, VK_PIPELINE_BIND_POINT_GRAPHICS, pl, 0, 1, &ds[0], 1, &off);
	      vkCmdBindDescriptorSets(cb, VK_PIPELINE_BIND_POINT_GRAPHICS, pl, 1, 1, &ds[1], 1, &off);
	      vkCmdPushConstants(cb, pl, VK_SHADER_STAGE_VERTEX_BIT, 0, 64, pc);
	      vkCmdSetScissor(cb, 0, 1, &sc);
	      vkCmdDrawIndexed(cb, 3, 1, 0, 0, 0));

	// the floor: append a 28-byte record to a growing buffer, as rec() does, with no Vulkan around it
	{
		size_t cap = 1 << 16, n = 0;
		unsigned char *p = malloc(cap);
		for (int pass = 0; pass < 2; pass++) {
			n = 0;
			t0 = now_ns();
			for (int i = 0; i < N; i++) {
				if (n + 28 > cap) { cap *= 2; p = realloc(p, cap); }
				uint32_t w[7] = { 9, 20, 3, 1, 0, 0, (uint32_t)i };
				memcpy(p + n, w, 28);
				n += 28;
			}
			t = now_ns() - t0;
		}
		printf("CC record-append(28B) %.1f\n", t / N);
		printf("CCSUM %zu\n", n + p[n - 1]);
	}
	printf("CCDONE\n");
	return 0;
}
