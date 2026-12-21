<div class="flex flex-col gap-2 bg-[#f4f4f4] p-4" testid="canvas">
	<div class="flex flex-row gap-3">
		<div class="p-4 bg-background rounded-lg w-[80px] h-[48px]" testid="card"></div>
		<div class="dark">
			<div class="bg-background w-[80px] h-[48px]" testid="dark-card"></div>
		</div>
		<div class="w-[120px] h-[48px] bg-linear-to-r from-[#ff0000] to-[#0000ff]" testid="grad-box"></div>
	</div>
	<div class="flex flex-row gap-4 p-4">
		<div class="w-[80px] h-[48px] bg-white shadow-[0_6px_8px_#000000]" testid="shadow-outer"></div>
		<div class="w-[80px] h-[48px] bg-white shadow-[inset_0_0_0_6px_#ff0000]" testid="shadow-inset"></div>
	</div>
	<div class="p-4 px-2" testid="order-a"></div>
	<div class="px-2 p-4" testid="order-b"></div>
	<div class="p-4 px-2 scoped" testid="order-scoped"></div>
</div>

<style>
	.scoped {
		padding-left: 33px;
	}
</style>
